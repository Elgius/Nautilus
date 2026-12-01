"use client";

import { useState, type FormEvent } from "react";

type Submission = "idle" | "pending" | "invalid" | "failed" | "joined";

export function WaitlistForm() {
  const [submission, setSubmission] = useState<Submission>("idle");
  const pending = submission === "pending";
  const invalid = submission === "invalid";
  const failed = submission === "failed";
  const joined = submission === "joined";

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || joined) return;
    const email = new FormData(event.currentTarget).get("email");
    setSubmission("pending");

    try {
      const response = await fetch("/api/waitlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      setSubmission(response.status === 204 ? "joined" : response.status === 400 ? "invalid" : "failed");
    } catch {
      setSubmission("failed");
    }
  }

  return (
    <div className="waitlist-signup">
      <form method="post" onSubmit={join} aria-busy={pending} hidden={joined}>
        <label htmlFor="waitlist-email">Email address</label>
        <div className="waitlist-fields">
          <input
            id="waitlist-email"
            name="email"
            type="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you@example.com"
            maxLength={254}
            required
            readOnly={pending}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid || failed ? "waitlist-error" : undefined}
            onChange={() => {
              if (invalid || failed) setSubmission("idle");
            }}
          />
          <button type="submit" disabled={pending}>
            {pending ? "Joining…" : "Join the waitlist"}
          </button>
        </div>
      </form>
      <div role="status">
        {joined ? (
          <p className="waitlist-confirmation">You’re on the waitlist.</p>
        ) : null}
      </div>
      {invalid || failed ? (
        <p className="waitlist-error" id="waitlist-error" role="alert">
          {invalid ? "Enter a valid email address." : "Couldn’t join the waitlist. Try again in a moment."}
        </p>
      ) : null}
    </div>
  );
}
