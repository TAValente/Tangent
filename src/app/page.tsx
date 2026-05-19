"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";

type Opportunity = {
  id: string;
  created_at: string;
  title: string;
  company: string | null;
  source_url: string | null;
  raw_description: string;
  summary: string | null;
  recommended_action: string | null;
  recommendation_reasoning: string | null;
  location: string | null;
  salary: string | null;
  category: string | null;
  job_type: string | null;
  last_reaction: string | null;
  last_reaction_comment: string | null;
  last_reacted_at: string | null;
};

const reactions = [
  { value: "skip", label: "Skip", tone: "red" },
  { value: "maybe", label: "Maybe", tone: "yellow" },
  { value: "cold_apply", label: "Cold apply", tone: "yellow" },
  { value: "investigate", label: "Investigate", tone: "green" },
  { value: "network_in", label: "Network in", tone: "green" },
  { value: "pursue_hard", label: "Jump on it", tone: "green" }
];

export default function Home() {
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [status, setStatus] = useState("");
  const [importSearch, setImportSearch] = useState("");
  const [importLocation, setImportLocation] = useState("");
  const [importLimit, setImportLimit] = useState(20);
  const [importPage, setImportPage] = useState(1);
  const [salaryMin, setSalaryMin] = useState("");
  const [manualText, setManualText] = useState("");
  const [manualTitle, setManualTitle] = useState("");
  const [manualCompany, setManualCompany] = useState("");
  const [isBusy, setIsBusy] = useState(false);

  const selected = useMemo(
    () => opportunities.find((opportunity) => opportunity.id === selectedId) ?? opportunities[0],
    [opportunities, selectedId]
  );

  const unreviewedCount = opportunities.filter((opportunity) => !opportunity.last_reaction).length;

  useEffect(() => {
    void loadOpportunities();
  }, []);

  useEffect(() => {
    setComment(selected?.last_reaction_comment ?? "");
  }, [selected?.id, selected?.last_reaction_comment]);

  async function loadOpportunities() {
    const { data, error } = await supabase
      .from("opportunities")
      .select("*")
      .order("last_reacted_at", { ascending: true, nullsFirst: true })
      .order("created_at", { ascending: false });

    if (error) {
      setStatus(error.message);
      return;
    }

    const rows = (data ?? []) as Opportunity[];
    setOpportunities(rows);
    setSelectedId((current) => current ?? rows[0]?.id ?? null);
  }

  async function importJobs(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsBusy(true);
    setStatus("Importing jobs...");

    try {
      const response = await fetch("/api/import/adzuna", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: importSearch,
          location: importLocation,
          page: importPage,
          limit: importLimit,
          salaryMin
        })
      });

      const result = (await response.json()) as { imported?: number; total?: number | null; error?: string };
      if (!response.ok) throw new Error(result.error || "Import failed.");
      setStatus(`Imported ${result.imported ?? 0} jobs from Adzuna${result.total ? ` (${result.total} matched)` : ""}.`);
      await loadOpportunities();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Import failed.");
    } finally {
      setIsBusy(false);
    }
  }

  async function addManualJob(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsBusy(true);
    setStatus("Saving pasted job...");

    const { data, error } = await supabase
      .from("opportunities")
      .insert({
        title: manualTitle,
        company: manualCompany || null,
        raw_description: manualText,
        summary: manualText.slice(0, 280),
        recommended_action: "unreviewed",
        recommendation_reasoning: "Added manually for reaction.",
        normalized: { source: "manual" }
      })
      .select()
      .single();

    setIsBusy(false);

    if (error) {
      setStatus(error.message);
      return;
    }

    setManualTitle("");
    setManualCompany("");
    setManualText("");
    setOpportunities([data as Opportunity, ...opportunities]);
    setSelectedId((data as Opportunity).id);
    setStatus("Saved pasted job.");
  }

  async function react(value: string) {
    if (!selected) return;
    setIsBusy(true);
    setStatus("Saving reaction...");

    const metadata = {
      title: selected.title,
      company: selected.company,
      sourceUrl: selected.source_url
    };

    const eventInsert = supabase.from("opportunity_events").insert({
      opportunity_id: selected.id,
      event_type: "reaction",
      value,
      metadata: { ...metadata, comment }
    });

    const opportunityUpdate = supabase
      .from("opportunities")
      .update({
        last_reaction: value,
        last_reaction_comment: comment || null,
        last_reacted_at: new Date().toISOString()
      })
      .eq("id", selected.id)
      .select()
      .single();

    const [{ error: eventError }, { data, error: updateError }] = await Promise.all([eventInsert, opportunityUpdate]);
    setIsBusy(false);

    if (eventError || updateError) {
      setStatus(eventError?.message || updateError?.message || "Could not save reaction.");
      return;
    }

    const updated = data as Opportunity;
    const nextRows = opportunities.map((opportunity) => (opportunity.id === updated.id ? updated : opportunity));
    setOpportunities(nextRows);
    setStatus(`Saved: ${labelFor(value)}.`);

    const currentIndex = nextRows.findIndex((opportunity) => opportunity.id === updated.id);
    const nextUnreviewed =
      nextRows.slice(currentIndex + 1).find((opportunity) => !opportunity.last_reaction) ??
      nextRows.find((opportunity) => !opportunity.last_reaction);

    setSelectedId(nextUnreviewed?.id ?? updated.id);
  }

  return (
    <main className="shell">
      <section className="topbar">
        <div>
          <p className="eyebrow">Signal</p>
          <h1>Review real opportunities</h1>
        </div>
        <div className="mode">{unreviewedCount} unreviewed</div>
      </section>

      <section className="workspace review-workspace">
        <aside className="source-panel">
          <form onSubmit={importJobs}>
            <h2>Import jobs</h2>
            <label>
              Search
              <input value={importSearch} onChange={(event) => setImportSearch(event.target.value)} />
            </label>
            <label>
              Location
              <input value={importLocation} onChange={(event) => setImportLocation(event.target.value)} />
            </label>
            <div className="form-row">
              <label>
                Page
                <input
                  min={1}
                  type="number"
                  value={importPage}
                  onChange={(event) => setImportPage(Number(event.target.value))}
                />
              </label>
              <label>
                Limit
                <input
                  max={50}
                  min={1}
                  type="number"
                  value={importLimit}
                  onChange={(event) => setImportLimit(Number(event.target.value))}
                />
              </label>
            </div>
            <label>
              Salary minimum
              <input value={salaryMin} onChange={(event) => setSalaryMin(event.target.value)} />
            </label>
            <button disabled={isBusy}>Import jobs</button>
          </form>

          <form onSubmit={addManualJob}>
            <h2>Paste one</h2>
            <label>
              Role
              <input value={manualTitle} onChange={(event) => setManualTitle(event.target.value)} required />
            </label>
            <label>
              Company
              <input value={manualCompany} onChange={(event) => setManualCompany(event.target.value)} />
            </label>
            <label>
              Description
              <textarea
                value={manualText}
                onChange={(event) => setManualText(event.target.value)}
                required
                rows={8}
              />
            </label>
            <button disabled={isBusy}>Save pasted job</button>
          </form>
          {status ? <p className="status">{status}</p> : null}
        </aside>

        <aside className="queue">
          <h2>Queue</h2>
          {opportunities.length === 0 ? <p className="muted">Import or paste jobs to begin.</p> : null}
          {opportunities.map((opportunity) => (
            <button
              className={opportunity.id === selected?.id ? "queue-item active" : "queue-item"}
              key={opportunity.id}
              onClick={() => setSelectedId(opportunity.id)}
            >
              <strong>{opportunity.title}</strong>
              <span>{opportunity.company || "Unknown company"}</span>
              <em>{opportunity.last_reaction ? labelFor(opportunity.last_reaction) : "Unreviewed"}</em>
            </button>
          ))}
        </aside>

        <section className="review">
          {selected ? (
            <>
              <div className="review-head">
                <div>
                  <p className="eyebrow">{selected.company || "Opportunity"}</p>
                  <h2>{selected.title}</h2>
                </div>
                <div className={selected.last_reaction ? "action reviewed" : "action"}>{selected.last_reaction ? labelFor(selected.last_reaction) : "Unreviewed"}</div>
              </div>

              <div className="meta">
                {selected.location ? <span>{selected.location}</span> : null}
                {selected.category ? <span>{selected.category}</span> : null}
                {selected.job_type ? <span>{selected.job_type}</span> : null}
                {selected.salary ? <span>{selected.salary}</span> : null}
                {selected.source_url ? (
                  <a href={selected.source_url} rel="noreferrer" target="_blank">
                    Source
                  </a>
                ) : null}
              </div>

              <p className="summary">{selected.summary}</p>

              <label>
                Reaction comment
                <textarea
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  placeholder="What made this worth skipping, investigating, or chasing?"
                  rows={4}
                />
              </label>

              <div className="reaction-grid">
                {reactions.map((reaction) => (
                  <button
                    className={`reaction ${reaction.tone}`}
                    disabled={isBusy}
                    key={reaction.value}
                    onClick={() => void react(reaction.value)}
                  >
                    {reaction.label}
                  </button>
                ))}
              </div>

              <details>
                <summary>Full description</summary>
                <p className="description">{selected.raw_description}</p>
              </details>
            </>
          ) : (
            <div className="empty">
              <h2>No jobs yet</h2>
              <p>Import from Remotive or paste a role to start collecting reactions.</p>
            </div>
          )}
        </section>
      </section>
    </main>
  );
}

function labelFor(value: string) {
  return reactions.find((reaction) => reaction.value === value)?.label ?? value;
}
