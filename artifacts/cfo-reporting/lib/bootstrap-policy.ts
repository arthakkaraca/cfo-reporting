// Only an operator-designated, server-verified Clerk identity may bootstrap an
// empty database. This is never derived from browser input or Clerk metadata.
export function canBootstrapFirm(clerkId: string, designatedClerkId: string | undefined): boolean {
  const approved = designatedClerkId?.trim();
  return !!approved && /^user_[A-Za-z0-9]+$/.test(approved) && approved === clerkId;
}
