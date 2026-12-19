// Read-only pull configuration. Never used by push or application runtime.
const assert=require("node:assert/strict");
const path=require("node:path");
const schema=process.env.CFO_PHASE2A_REVIEW_SCHEMA;
assert.match(schema??"",/^financial_diff_[0-9a-f]{12}$/);
assert.notEqual(process.env.REPLIT_DEPLOYMENT,"1");
module.exports={
  dialect:"postgresql",
  schemaFilter:[schema],
  out:path.join(__dirname,"../../../.local/phase2a-introspection",schema),
  dbCredentials:{url:process.env.DATABASE_URL}
};
