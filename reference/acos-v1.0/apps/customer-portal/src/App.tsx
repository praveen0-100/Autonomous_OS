import React from "react";

export function CustomerPortal({ organizationName = "Customer Workspace" }: { organizationName?: string }) {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "2rem" }}>
      <h1>{organizationName}</h1>
      <p>ACOS Customer Portal · Subscriptions, Deliverables & Support</p>
    </main>
  );
}
export default CustomerPortal;
