import { escapeHtml } from "./enrollment.js";
import { quizService } from "./quiz-service.js";
import { supabase } from "./supabase.js";

const format = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const percentage = value => Math.min(100, Math.max(0, Number(value) || 0));

function scoreLabels(score, weight) {
  return `<span class="overview-scale" role="img" aria-label="${format.format(weight)}% of subject weight covered">
    <span>0</span>
    ${percentage(weight) > 0 && percentage(weight) < 100 ? `<span class="overview-scale-label" style="--position:${percentage(weight)}%">${format.format(weight)}</span>` : ""}
    <span>100</span>
  </span>${score == null ? "" : `<span class="overview-raw-score">Raw Score - ${format.format(score)}/${format.format(weight)}</span>`}`;
}

function subjectCard(subject, standing, action, unavailable, reminders = []) {
  const { status, own_score: score, total_weight: weight, rank, submitted_students: count,
    tie_count: ties, missing_assessments: missing } = standing ?? {};
  const ranked = status === "available";
  const hasCoverage = weight != null && status !== "group_not_assigned";
  const heading = `<span class="overview-card-heading">
    <strong>${escapeHtml(subject.code || subject.name)}</strong>
    ${ranked ? `<span class="overview-rank" aria-label="${Number(ties) > 1 ? "Joint rank" : "Rank"} ${format.format(rank)} of ${format.format(count)}"><span aria-hidden="true">${Number(ties) > 1 ? "Joint rank" : "Rank"} <strong>${format.format(rank)}</strong>/${format.format(count)}</span></span>` : ""}
  </span>`;
  const reminder = reminders.length === 1
    ? `Missing score: ${reminders[0]}` : "Some assessment scores are missing";
  const message = unavailable || ({
    no_active_components: "Waiting for enough scores to calculate standing.",
    missing_scores: missing?.length ? `Enter ${missing.map(a => a.name).join(", ")} to see your overall standing.` : "Enter the remaining scores to see your overall standing.",
    insufficient_submissions: "Rank appears after five complete submissions.",
    group_not_assigned: "Your teaching group is pending."
  })[status];
  const progress = hasCoverage ? `
    <span class="overview-track" aria-hidden="true">
      ${score == null ? "" : `<span class="overview-fill" style="inline-size:${percentage(score)}%"></span>`}
      <span class="overview-marker" style="inset-inline-start:${percentage(weight)}%"></span>
    </span>
    ${scoreLabels(score, weight)}
    <span class="overview-detail">${format.format(100 - percentage(weight))}% of subject weight remaining</span>` : "";
  const reminderClass = reminders.length ? " overview-card-missing" : "";
  const detail = reminders.length ? reminder : message;
  const content = `${heading}${progress}${detail ? `<span class="overview-detail${reminders.length ? " overview-reminder" : ""}">${escapeHtml(detail)}</span>` : ""}`;
  return action === null
    ? `<div class="panel overview-card${reminderClass}">${content}</div>`
    : `<button class="panel overview-card${reminderClass}" type="button" data-subject-index="${action}" title="${escapeHtml(subject.name)}">${content}</button>`;
}

export async function mountOverview(root, {
  client = supabase, termId, demoSubjects = null, onTermChange, onSubject
}) {
  const service = quizService(client);
  const ticket = Symbol();
  root.overviewRequest = ticket;
  const isCurrent = () => root.isConnected && root.overviewRequest === ticket;
  root.innerHTML = '<p role="status">Loading your subjects…</p>';

  try {
    const catalog = demoSubjects
      ? { terms: [{ id: "demo", name: "Term 2", term_number: 2 }], subjects: demoSubjects.map(s => ({ ...s, term_id: "demo" })) }
      : await service.catalog({ allowEmpty: true });
    if (!isCurrent()) return;

    const { terms, subjects, assessments } = catalog;
    const term = terms.find(t => String(t.id) === termId)
      || terms.find(t => Number(t.term_number) === 2)
      || terms.find(t => subjects.some(s => s.term_id === t.id))
      || terms[0];
    if (!term) {
      root.innerHTML = '<p class="panel enrollment-empty">No terms are available for your batch yet.</p>';
      return;
    }

    root.innerHTML = `
      <div class="overview-toolbar">
        <div class="select-wrap"><select aria-label="Term">${terms.map(t =>
          `<option value="${escapeHtml(t.id)}"${t.id === term.id ? " selected" : ""}>${escapeHtml(t.name)}</option>`
        ).join("")}</select></div>
      </div>
      <div class="overview-grid" aria-busy="true"><p role="status">Loading subject standings…</p></div>`;
    const picker = root.querySelector("select");
    const grid = root.querySelector(".overview-grid");
    picker.addEventListener("change", () => {
      showTerm(terms.find(t => String(t.id) === picker.value));
    });
    await showTerm(term);

    async function showTerm(selected) {
      onTermChange(String(selected.id));
      const request = Symbol();
      grid.overviewRequest = request;
      grid.setAttribute("aria-busy", "true");
      grid.innerHTML = '<p role="status">Loading subject standings…</p>';
      const termSubjects = subjects.filter(subject => subject.term_id === selected.id);
      const cards = await Promise.all(termSubjects.map(async (subject, index) => {
        if (demoSubjects) {
          return subjectCard(subject, { own_score: subject.score, total_weight: 100 }, index);
        }
        if (!assessments.some(a => a.subject_id === subject.id)) {
          return subjectCard(subject, null, null, "No assessments published yet.");
        }
        try {
          const result = await service.performance({ subject, cumulative: true });
          const standing = result.comparisons.find(c => c.scope === "subject_group");
          return subjectCard(subject, standing, index, undefined, standing?.score_reminders);
        } catch (error) {
          const message = error.message === "Lock your subject enrollment before viewing standings."
            ? "Lock your subject enrollment to see your standing." : "Standing is currently unavailable.";
          return subjectCard(subject, null, null, message);
        }
      }));
      if (!isCurrent() || grid.overviewRequest !== request) return;
      grid.innerHTML = cards.join("") || '<p class="panel enrollment-empty">No enrolled subjects for this term.</p>';
      grid.setAttribute("aria-busy", "false");
      grid.querySelectorAll("[data-subject-index]").forEach(card => {
        card.addEventListener("click", () => onSubject(selected.id, termSubjects[Number(card.dataset.subjectIndex)].id));
      });
    }
  } catch (error) {
    if (!isCurrent()) return;
    root.innerHTML = `<section class="panel score-form"><p role="alert">${escapeHtml(error.message)}</p><button type="button" class="secondary-btn">Retry</button></section>`;
    root.querySelector("button").addEventListener("click", () => {
      mountOverview(root, { client, termId, demoSubjects, onTermChange, onSubject });
    });
  }
}
