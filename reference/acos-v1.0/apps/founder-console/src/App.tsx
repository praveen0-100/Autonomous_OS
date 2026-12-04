import React from "react";

export interface ApprovalItem {
  id: string;
  action_type: string;
  resource_ref: string;
  requested_by: string;
  status: "pending" | "approved" | "rejected" | "consumed" | "expired";
}

export function FounderConsole({ approvals = [] }: { approvals?: ApprovalItem[] }) {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", padding: "2rem" }}>
      <h1>ACOS Founder Console</h1>
      <p>Guarded Autonomy · Policy-Enforced Approvals</p>
      <section>
        <h2>Pending Approvals ({approvals.filter((a) => a.status === "pending").length})</h2>
        <ul>
          {approvals.map((a) => (
            <li key={a.id}>
              <strong>{a.action_type}</strong> on {a.resource_ref} — {a.status}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
export default FounderConsole;
