import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { db, pool, organizationsTable, usersTable, companiesTable, integrationsTable, qboConnectionsTable, accountsTable, accountMappingsTable, companyReportTemplatesTable, reportTemplatesTable, reportSectionsTable, reportLinesTable, financialReportSnapshotsTable } from "@workspace/db";
import { AccessError, type Tenant } from "../access";
import { AccountingError } from "../accounting/errors";
import { getChartData } from "../accounting/service";
import { saveConnection } from "../qbo/token-store";
import { getFinancialView, refreshFinancials } from "./service";
import { completedMonth, reportingPeriods } from "./periods";
import { decimal, percent, sum, units } from "./decimal";
import { aggregateFinancials } from "./aggregation";
import { parseProfitAndLoss } from "./qbo-reports";
import { periodKeys, type Category, type Period } from "./types";

const cell = (id: string, amount: string, name = "Same account name") => ({ type: "Data", ColData: [{ id, value: name }, { value: amount }] });
function report(period: Period, basis = "Accrual", negative = false) {
  const income = [
    cell("10","100.10"), cell("11","-0.30"),
    { type:"Section", Header:{ColData:[{id:"20",value:"Parent"},{value:""}]}, Rows:{Row:[cell("21","10.10")]}, Summary:{ColData:[{value:"Parent total"},{value:"50.20"}]} },
    cell("70","10.00"), cell("0","0"),
  ];
  const amounts: Record<Category, unknown[]> = {
    Income: income, COGS:[cell("30","40")], Expenses:[cell("40","20"),cell("41",negative?"-5":"5")],
    OtherIncome:[cell("50","2")], OtherExpenses:[cell("60","3")],
  };
  const totals: Record<Category,string> = { Income:"160",COGS:"40",Expenses:negative?"15":"25",OtherIncome:"2",OtherExpenses:"3" };
  const net = negative ? "104" : "94";
  return {
    Header: { ReportName:"ProfitAndLoss",ReportBasis:basis,StartPeriod:period.start,EndPeriod:period.end,Currency:"USD",Time:"2026-10-01T13:00:00Z",SummarizeColumnsBy:"Total",Option:[] },
    Columns: { Column:[{ColType:"Account"},{ColType:"Money"}] },
    Rows:{Row:[...Object.entries(amounts).map(([group,rows]) => ({
      type:"Section",group,Header:{ColData:[{value:group},{value:""}]},Rows:{Row:rows},
      Summary:{ColData:[{value:`Total ${group}`},{value:totals[group as Category]}]},
    })),{type:"Section",group:"NetIncome",Summary:{ColData:[{value:"Net Income"},{value:net}]}}]},
  };
}
async function run() {
  if (process.env.NODE_ENV === "production") throw new Error("Development-only synthetic financial regression.");
  process.env.QBO_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("hex");
  process.env.QBO_CLIENT_ID="synthetic-client"; process.env.QBO_CLIENT_SECRET="synthetic-secret";
  process.env.QBO_REDIRECT_URI="https://example.com/api/qbo/callback";
  const org=randomUUID(), otherOrg=randomUUID(), user=randomUUID(), company=randomUUID(), sibling=randomUUID();
  const tenant: Tenant={userId:user,organizationId:org,organizationName:"Synthetic financial firm",role:"OWNER"};
  const member: Tenant={...tenant,role:"MEMBER"}, admin:Tenant={...tenant,role:"ADMIN"}, foreign:Tenant={...tenant,organizationId:otherOrg};
  const originalFetch=globalThis.fetch;
  let basis="Accrual", fail=false, missingId=false, malformed=false, mismatchedBasis=false, mismatchedCurrency=false, first401=false;
  let calls=0, tokenCalls=0;
  let pausePreferences: (() => Promise<void>) | null = null;
  const requestedPeriods: Period[] = [];
  const ownedAccounts:string[]=[];
  try {
    assert.equal(completedMonth(new Date("2026-01-01T00:00:00Z")),"2025-12");
    const leap=reportingPeriods("2024-02");
    assert.deepEqual(leap.current,{start:"2024-02-01",end:"2024-02-29"});
    assert.deepEqual(leap.priorYear,{start:"2023-02-01",end:"2023-02-28"});
    assert.deepEqual(reportingPeriods("2026-01").priorMonth,{start:"2025-12-01",end:"2025-12-31"});
    assert.deepEqual(reportingPeriods("2026-01",7).ytd,{start:"2025-07-01",end:"2026-01-31"});
    assert.equal(reportingPeriods("2026-07",7).ytd.start,"2026-07-01");
    assert.throws(()=>reportingPeriods("2026-13"),AccountingError);
    assert.equal(sum(["1000000000000000.12345678","-1000000000000000","0.87654322"]),"1");
    assert.equal(decimal(units("-0.00")),"0"); assert.equal(percent("1","3"),"33.33"); assert.equal(percent("-1","3"),"-33.33");
    assert.equal(percent("1","0"),null); assert.throws(()=>units("0.123456789"));
    const parsed=parseProfitAndLoss(report(leap.current),leap.current,"Accrual");
    assert.equal(parsed.accounts.find(a=>a.qboAccountId==="20")!.amount,"40.1","Subtract child activity from parent rollup, never double count.");
    assert.equal(parsed.accounts.find(a=>a.qboAccountId==="21")!.amount,"10.1");
    const empty=report(leap.current);
    empty.Rows.Row=[]; empty.Header.Option=[{Name:"NoReportData",Value:"true"}] as never[];
    assert.equal(parseProfitAndLoss(empty,leap.current,"Accrual").netIncome,null);
    const duplicate=report(leap.current); (duplicate.Rows.Row[0] as {Rows:{Row:unknown[]}}).Rows.Row.push(cell("10","0"));
    assert.throws(()=>parseProfitAndLoss(duplicate,leap.current,"Accrual"),AccountingError);
    const rawMissing=report(leap.current); delete (rawMissing.Rows.Row[0] as {Rows:{Row:{ColData:{id?:string}[]}[]}}).Rows.Row[0]!.ColData[0]!.id;
    assert.throws(()=>parseProfitAndLoss(rawMissing,leap.current,"Accrual"),e=>e instanceof AccountingError&&e.code==="account_ids_unavailable");
    await db.insert(organizationsTable).values([{id:org,name:"Synthetic financial firm"},{id:otherOrg,name:"Synthetic foreign firm"}]);
    await db.insert(usersTable).values({id:user,clerkId:`synthetic-financial-${user}`});
    await db.insert(companiesTable).values([{id:company,organizationId:org,name:"Synthetic financial business"},{id:sibling,organizationId:org,name:"Synthetic sibling"}]);
    const realm=String(BigInt(`0x${randomBytes(8).toString("hex")}`));
    await saveConnection(tenant,company,realm,async()=>({
      companyName:"Synthetic financial business",tokens:{accessToken:"synthetic-access",refreshToken:"synthetic-refresh",accessTokenExpiresAt:Date.now()+3600_000,refreshTokenExpiresAt:Date.now()+86400_000},
    }));
    const [connection]=await db.select().from(qboConnectionsTable).where(eq(qboConnectionsTable.companyId,company));
    const chart=await getChartData(tenant,company), revenue=chart.template.lines.find(l=>l.name==="Product Revenue")!, cogs=chart.template.lines.find(l=>l.name==="Product / Material Costs")!, da=chart.template.lines.find(l=>l.name==="Depreciation & Amortization")!;
    const groups:Record<string,string>={"10":"Income","11":"Income","20":"Income","21":"Income","30":"Cost of Goods Sold","40":"Expense","41":"Expense","50":"Other Income","60":"Other Expense","0":"Income"};
    for(const [qboId,type] of Object.entries(groups)){
      const id=randomUUID();ownedAccounts.push(id);
      await db.insert(accountsTable).values({id,companyId:company,integrationId:connection!.integrationId,qboAccountId:qboId,name:"Same account name",accountType:type,accountSubType:qboId==="41"?"Depreciation":null,active:true,sourceFingerprint:"synthetic"});
      const line=qboId==="10"?revenue:qboId==="30"?cogs:qboId==="41"?da:null;
      if(line)await db.insert(accountMappingsTable).values({companyId:company,accountId:id,templateId:chart.template.id,reportLineId:line.id,mappedByUserId:user});
    }
    const mappingBefore=await db.select().from(accountMappingsTable).where(eq(accountMappingsTable.companyId,company));
    globalThis.fetch=async(url,init)=>{
      calls++;const u=new URL(String(url));assert.equal(init?.method,"GET","Only GET requests to QBO data endpoints.");
      if(u.pathname.includes("/tokens/bearer")){
        tokenCalls++;return Response.json({access_token:"rotated-financial-access",refresh_token:"rotated-financial-refresh",expires_in:3600,x_refresh_token_expires_in:86400});
      }
      assert.equal(u.hostname,"sandbox-quickbooks.api.intuit.com");assert.equal(u.searchParams.get("minorversion"),"75");
      if(fail)return new Response("private provider fault synthetic-token synthetic-realm",{status:503});
      if(first401){first401=false;return new Response("",{status:401});}
      if(u.pathname.endsWith("/preferences")){
        await pausePreferences?.();
        return Response.json({Preferences:{ReportPrefs:{ReportBasis:basis},AccountingInfoPrefs:{FirstMonthOfFiscalYear:"July"}}});
      }
      assert.match(u.pathname,/\/reports\/ProfitAndLoss$/);assert.equal(u.searchParams.get("accounting_method"),basis);assert.equal(u.searchParams.get("summarize_column_by"),"Total");
      const range={start:u.searchParams.get("start_date")!,end:u.searchParams.get("end_date")!};
      requestedPeriods.push(range);
      const payload=report(range,basis);
      if(missingId)delete (payload.Rows.Row[0] as {Rows:{Row:{ColData:{id?:string}[]}[]}}).Rows.Row[0]!.ColData[0]!.id;
      if(malformed)payload.Columns.Column=[];
      if(mismatchedBasis)payload.Header.ReportBasis="Cash";
      if(mismatchedCurrency&&u.searchParams.get("start_date")==="2026-08-01")payload.Header.Currency="EUR";
      return Response.json(payload);
    };
    const notFetched=await getFinancialView(member,company,"2026-09");assert.equal(notFetched.snapshot,null);assert.equal(calls,0);
    await assert.rejects(()=>refreshFinancials(member,company,{month:"2026-09"}),AccessError);
    await assert.rejects(()=>refreshFinancials(foreign,company,{month:"2026-09"}),AccessError);
    await assert.rejects(()=>getFinancialView(foreign,company,"2026-09"),AccessError);
    await assert.rejects(()=>refreshFinancials(tenant,company,{month:"2026-09",organizationId:org}),AccountingError);
    assert.equal(calls,0,"Authorization and input rejection must precede any QBO calls.");
    const view=await refreshFinancials(admin,company,{month:"2026-09"});
    assert.equal(calls,5); assert.equal(view.snapshot!.basis,"Accrual");assert.equal(view.periods!.ytd.start,"2026-07-01");
    assert.deepEqual(requestedPeriods,[
      {start:"2026-09-01",end:"2026-09-30"},{start:"2026-08-01",end:"2026-08-31"},
      {start:"2025-09-01",end:"2025-09-30"},{start:"2026-07-01",end:"2026-09-30"},
    ]);
    const unknown=view.accounts.find(a=>a.qboAccountId==="70")!;assert.equal(unknown.accountId,null);assert.equal(unknown.mapping,null,"Identical names do not match.");
    for(const p of periodKeys){
      assert.equal(view.reconciliation![p].sourceNetIncome,"94");assert.equal(view.reconciliation![p].difference,"0");
      assert.equal(view.reconciliation![p].reconciled,true);assert.equal(view.reconciliation![p].mappedNetIncome,"55.1");
      assert.equal(view.unmapped[p].netAmount,"38.9");assert.equal(view.unmapped[p].count,7);
    }
    assert.ok(view.sections.flatMap(s=>s.rows).some(r=>r.name==="Gross Profit %"&&r.values.current==="60.04"));
    assert.ok(view.sections.flatMap(s=>s.rows).some(r=>r.name==="EBITDA"&&r.values.current==="60.1"));
    const memberView=await getFinancialView(member,company,"2026-09");assert.equal(memberView.canRefresh,false);assert.equal(calls,5);
    assert.equal((await getFinancialView(member,sibling,"2026-09")).snapshot,null,"Sibling Company cannot see snapshots.");
    const savedId=view.snapshot!.id;
    for(const flag of ["provider","id","shape","basis","currency"]){
      fail=flag==="provider";missingId=flag==="id";malformed=flag==="shape";mismatchedBasis=flag==="basis";mismatchedCurrency=flag==="currency";
      await assert.rejects(()=>refreshFinancials(tenant,company,{month:"2026-09"}),e=>e instanceof AccountingError&&!e.message.includes("synthetic-token"));
      assert.equal((await getFinancialView(member,company,"2026-09")).snapshot!.id,savedId,"Failure preserves last complete immutable snapshot.");
    }
    fail=false;missingId=false;malformed=false;mismatchedBasis=false;mismatchedCurrency=false;
    const inconsistent=structuredClone((await db.select().from(financialReportSnapshotsTable).where(eq(financialReportSnapshotsTable.id,savedId)))[0]!.payload) as never;
    const snapshot=inconsistent as import("./types").FinancialSnapshot;
    snapshot.reports.current.netIncome="95";
    const mismatched=aggregateFinancials(snapshot,[],null);assert.equal(mismatched.reconciliation.current.reconciled,false);assert.equal(mismatched.reconciliation.current.difference,"-1");
    const negativeReport=parseProfitAndLoss(report(leap.current,"Accrual",true),leap.current,"Accrual");assert.equal(negativeReport.netIncome,"104");
    // Forced refresh uses the existing token rotation infrastructure.
    const dataFetch=globalThis.fetch;
    globalThis.fetch=async(url,init)=>{
      if(String(url).includes("/tokens/bearer")){
        tokenCalls++;assert.equal(init?.method,"POST");return Response.json({access_token:"rotated-financial-access",refresh_token:"rotated-financial-refresh",expires_in:3600,x_refresh_token_expires_in:86400});
      }
      return dataFetch(url,init);
    };
    first401=true;basis="Cash";
    const cash=await refreshFinancials(tenant,company,{month:"2026-09"});assert.equal(cash.snapshot!.basis,"Cash");assert.equal(tokenCalls,1);
    assert.equal((await db.select().from(financialReportSnapshotsTable).where(eq(financialReportSnapshotsTable.companyId,company))).length,2,"Five failed refreshes inserted no partial snapshots.");
    let entered!: () => void, release!: () => void;
    const enteredPreferences=new Promise<void>(resolve=>{entered=resolve;});
    const releasePreferences=new Promise<void>(resolve=>{release=resolve;});
    pausePreferences=async()=>{entered();await releasePreferences;};
    const runningRefresh=refreshFinancials(tenant,company,{month:"2026-09"});
    await enteredPreferences;
    try {
      await assert.rejects(()=>refreshFinancials(admin,company,{month:"2026-09"}),e=>e instanceof AccountingError&&e.code==="financial_refresh_in_progress");
    } finally {release();}
    const afterConcurrent=await runningRefresh;
    pausePreferences=async()=>{await db.update(qboConnectionsTable).set({realmId:`synthetic-reconnected-${randomUUID()}`}).where(eq(qboConnectionsTable.companyId,company));};
    try {
      await assert.rejects(()=>refreshFinancials(tenant,company,{month:"2026-09"}),e=>e instanceof AccountingError&&e.code==="financial_connection_changed");
      assert.equal((await db.select().from(financialReportSnapshotsTable).where(eq(financialReportSnapshotsTable.companyId,company))).length,3);
      assert.equal((await getFinancialView(member,company,"2026-09")).snapshot,null,"Reconnected realm cannot read previous realm's cached financials.");
    } finally {pausePreferences=null;await db.update(qboConnectionsTable).set({realmId:realm}).where(eq(qboConnectionsTable.companyId,company));}
    assert.equal((await getFinancialView(member,company,"2026-09")).snapshot!.id,afterConcurrent.snapshot!.id);
    assert.deepEqual(await db.select().from(accountMappingsTable).where(eq(accountMappingsTable.companyId,company)),mappingBefore);
    assert.equal((await db.select().from(accountsTable).where(eq(accountsTable.companyId,company))).length,10);
    const foreignKeyFailure=(e:unknown)=>(e as {cause?:{code?:string}}).cause?.code==="23503";
    await assert.rejects(()=>db.insert(financialReportSnapshotsTable).values({companyId:company,organizationId:otherOrg,integrationId:connection!.integrationId,sourceIdentity:"test",month:"2026-09",payload:{},initiatedByUserId:user}),foreignKeyFailure);
    console.info("PASS: financial dates/fiscal YTD, parent rollups, reliable IDs/no name matching, exact decimals, negative/zero amounts, all-period reconciliation, unmapped activity, OWNER/ADMIN/MEMBER and tenant/Company isolation, immutable failure preservation, basis/currency guards, 401 token refresh and unchanged accounts/mappings.");
  } finally {
    globalThis.fetch=originalFetch;
    await db.delete(financialReportSnapshotsTable).where(eq(financialReportSnapshotsTable.companyId,company));
    await db.delete(accountMappingsTable).where(eq(accountMappingsTable.companyId,company));
    if(ownedAccounts.length)await db.delete(accountsTable).where(inArray(accountsTable.id,ownedAccounts));
    await db.delete(companyReportTemplatesTable).where(inArray(companyReportTemplatesTable.companyId,[company,sibling]));
    const templates=await db.select({id:reportTemplatesTable.id}).from(reportTemplatesTable).where(eq(reportTemplatesTable.organizationId,org));
    for(const t of templates){await db.delete(reportLinesTable).where(eq(reportLinesTable.templateId,t.id));await db.delete(reportSectionsTable).where(eq(reportSectionsTable.templateId,t.id));}
    await db.delete(reportTemplatesTable).where(eq(reportTemplatesTable.organizationId,org));
    await db.delete(qboConnectionsTable).where(eq(qboConnectionsTable.companyId,company));
    await db.delete(integrationsTable).where(eq(integrationsTable.companyId,company));
    await db.delete(companiesTable).where(inArray(companiesTable.id,[company,sibling]));
    await db.delete(usersTable).where(eq(usersTable.id,user));
    await db.delete(organizationsTable).where(inArray(organizationsTable.id,[org,otherOrg]));
    await pool.end();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});