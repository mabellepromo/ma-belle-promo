// Page publique de la consultation « AGE 2027 : ta date, ton avis ».
// Adresse : /consultation#<token>. Le token est lu dans le navigateur (après
// « # », donc jamais envoyé au serveur web) puis transmis UNIQUEMENT dans le
// corps des appels RPC get_survey / submit_survey (requêtes POST).
// Ouvrir la page n'enregistre rien : seul le bouton « Envoyer » écrit.

import { useCallback, useEffect, useRef, useState } from "react";
import { Helmet } from "react-helmet-async";
import { supabase } from "@/lib/supabase";
import {
  Q1_OPTIONS, Q2_OPTIONS, Q3_OPTIONS, Q3_EXCLUSIVE, Q4_MAX_LENGTH,
  SURVEY_COLORS as C, SURVEY_CONTACT_EMAIL, SURVEY_TEXTS, SURVEY_TITLE,
  buildIntro, contactAllowed, isWellFormedToken, labelOf, toggleQ3,
} from "@/lib/surveyAge";

const EMPTY_DRAFT = { q1: "", q2: "", q3: [], contact_ok: false, q4: "" };

const FONT_TEXT = "'DM Sans', system-ui, -apple-system, 'Segoe UI', sans-serif";
const FONT_TITLE = "'DM Serif Display', Georgia, 'Times New Roman', serif";

// Lit le token dans le fragment d'URL (#…), sans jamais le journaliser
function readTokenFromHash() {
  try {
    return decodeURIComponent(window.location.hash.replace(/^#/, "")).trim();
  } catch {
    return "";
  }
}

// Date lisible, heure de Lomé (UTC+0)
function formatDay(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("fr-FR", {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  });
}

function draftFromAnswers(answers) {
  if (!answers) return EMPTY_DRAFT;
  return {
    q1: answers.q1 || "",
    q2: answers.q2 || "",
    q3: Array.isArray(answers.q3) ? answers.q3 : [],
    contact_ok: Boolean(answers.contact_ok),
    q4: answers.q4 || "",
  };
}

// Charge utile envoyée au serveur (qui revalide tout)
function toPayload(draft) {
  const q4 = draft.q4.trim();
  return {
    q1: draft.q1,
    q2: draft.q2,
    q3: draft.q3,
    contact_ok: contactAllowed(draft.q3) ? draft.contact_ok : false,
    q4: q4 === "" ? null : q4,
  };
}

function validate(draft) {
  const errors = {};
  if (!draft.q1) errors.q1 = "Choisis une réponse.";
  if (!draft.q2) errors.q2 = "Choisis une réponse.";
  if (draft.q3.length === 0) errors.q3 = "Coche au moins une case.";
  if (draft.q4.length > Q4_MAX_LENGTH) errors.q4 = `${Q4_MAX_LENGTH} caractères maximum.`;
  return errors;
}

// ── Mise en page ────────────────────────────────────────────────────────────

function Shell({ children }) {
  return (
    <div className="min-h-screen" style={{ background: C.paper, color: C.ink, fontFamily: FONT_TEXT }}>
      <Helmet>
        <title>{SURVEY_TITLE} · Ma Belle Promo</title>
        <meta name="robots" content="noindex, nofollow, noarchive" />
        <meta name="referrer" content="no-referrer" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&family=DM+Serif+Display&display=swap"
        />
      </Helmet>
      <header style={{ background: C.ink }}>
        <div className="max-w-xl mx-auto px-5 py-4 flex items-center gap-3">
          <img src="/Logo Redesign1.webp" alt="" width="36" height="36"
            className="w-9 h-9 rounded-full object-cover" style={{ border: `2px solid ${C.amber}` }} />
          <p className="text-sm font-medium text-white">Ma Belle Promo</p>
        </div>
      </header>
      <main className="max-w-xl mx-auto px-5 pt-6 pb-16">{children}</main>
    </div>
  );
}

function Title({ children, focusRef }) {
  return (
    <h1 ref={focusRef} tabIndex={-1}
      className="text-[1.9rem] leading-tight mb-3 outline-none"
      style={{ fontFamily: FONT_TITLE, color: C.ink }}>
      {children}
    </h1>
  );
}

function Notice({ tone = "info", children, role }) {
  const styles = tone === "error"
    ? { background: "#fdecea", borderColor: "#b42318", color: "#7a1a12" }
    : tone === "warning"
      ? { background: "#fff4e0", borderColor: C.amber, color: C.ink }
      : { background: "#ffffff", borderColor: C.green, color: C.ink };
  return (
    <div role={role} className="rounded-xl border-l-4 px-4 py-3 text-[0.95rem] leading-relaxed mb-5" style={styles}>
      {children}
    </div>
  );
}

function LostLink() {
  return (
    <p className="text-[0.95rem] mt-4" style={{ color: C.green }}>
      Lien perdu :{" "}
      <a href={`mailto:${SURVEY_CONTACT_EMAIL}`} className="underline font-medium" style={{ color: C.ink }}>
        {SURVEY_CONTACT_EMAIL}
      </a>
    </p>
  );
}

function PrimaryButton({ children, disabled, onClick, type = "button" }) {
  return (
    <button type={type} onClick={onClick} disabled={disabled}
      className="w-full min-h-[56px] rounded-2xl px-5 text-base font-bold text-white transition-opacity
                 disabled:opacity-60 focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
      style={{ background: C.green, "--tw-ring-color": C.ink }}>
      {children}
    </button>
  );
}

function SecondaryButton({ children, onClick }) {
  return (
    <button type="button" onClick={onClick}
      className="w-full min-h-[52px] rounded-2xl px-5 text-base font-bold border-2 bg-white
                 focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
      style={{ borderColor: C.green, color: C.ink, "--tw-ring-color": C.ink }}>
      {children}
    </button>
  );
}

// ── Questions ───────────────────────────────────────────────────────────────

const choiceClass =
  "flex items-center gap-3 min-h-[56px] rounded-2xl border-2 bg-white px-4 py-3 cursor-pointer " +
  "text-[1rem] leading-snug transition-colors " +
  "has-[:checked]:border-[#2a6040] has-[:checked]:bg-[#2a6040]/10 " +
  "has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-[#0a1f12] has-[:focus-visible]:ring-offset-2";

function QuestionBlock({ id, number, title, required, hint, error, children, fieldsetRef }) {
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ");
  return (
    <fieldset ref={fieldsetRef} tabIndex={-1} aria-describedby={describedBy || undefined}
      className="mb-8 outline-none">
      <legend className="text-[1.15rem] font-bold leading-snug mb-1" style={{ color: C.ink }}>
        <span style={{ color: C.green }}>Q{number}.</span> {title}{" "}
        <span className="text-sm font-normal" style={{ color: C.green }}>
          ({required ? "obligatoire" : "facultatif"})
        </span>
      </legend>
      {hint && <p id={`${id}-hint`} className="text-sm mb-3" style={{ color: C.green }}>{hint}</p>}
      {!hint && <div className="mb-3" />}
      {error && (
        <p id={`${id}-error`} className="text-sm font-bold mb-2" style={{ color: "#b42318" }}>{error}</p>
      )}
      <div className="flex flex-col gap-3">{children}</div>
    </fieldset>
  );
}

function RadioChoice({ name, option, checked, onChange }) {
  return (
    <label className={choiceClass} style={{ borderColor: checked ? C.green : "#d8d2c4" }}>
      <input type="radio" name={name} value={option.value} checked={checked}
        onChange={() => onChange(option.value)}
        className="w-5 h-5 shrink-0" style={{ accentColor: C.green }} />
      <span>{option.label}</span>
    </label>
  );
}

function CheckboxChoice({ name, option, checked, onChange, note }) {
  return (
    <label className={choiceClass} style={{ borderColor: checked ? C.green : "#d8d2c4" }}>
      <input type="checkbox" name={name} value={option.value} checked={checked}
        onChange={() => onChange(option.value)}
        className="w-5 h-5 shrink-0 rounded" style={{ accentColor: C.green }} />
      <span>
        {option.label}
        {note && <span className="block text-sm" style={{ color: C.green }}>{note}</span>}
      </span>
    </label>
  );
}

// ── Récapitulatif ───────────────────────────────────────────────────────────

function Recap({ answers }) {
  const d = draftFromAnswers(answers);
  const rows = [
    { q: "Date", a: labelOf(Q1_OPTIONS, d.q1) },
    { q: "Avenir de MBP", a: labelOf(Q2_OPTIONS, d.q2) },
    { q: "Ta contribution", a: d.q3.map((v) => labelOf(Q3_OPTIONS, v)).join(" · ") },
  ];
  if (contactAllowed(d.q3)) {
    rows.push({ q: "Recontact par le bureau", a: d.contact_ok ? "Oui" : "Non" });
  }
  rows.push({ q: "Sujet pour l'AGE", a: d.q4 || "—" });

  return (
    <dl className="rounded-2xl bg-white border-2 divide-y mb-6" style={{ borderColor: "#d8d2c4" }}>
      {rows.map((r) => (
        <div key={r.q} className="px-4 py-3">
          <dt className="text-sm" style={{ color: C.green }}>{r.q}</dt>
          <dd className="text-[1rem] font-medium break-words whitespace-pre-line">{r.a}</dd>
        </div>
      ))}
    </dl>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export default function SurveyAge() {
  const [token, setToken] = useState(readTokenFromHash);
  // missing | loading | invalid | load_error | not_open | closed | view | form
  const [phase, setPhase] = useState("loading");
  const [info, setInfo] = useState(null);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [justSaved, setJustSaved] = useState(false);

  const titleRef = useRef(null);
  const fieldRefs = { q1: useRef(null), q2: useRef(null), q3: useRef(null), q4: useRef(null) };

  // Le token peut changer si l'utilisateur colle un autre lien dans le même onglet
  useEffect(() => {
    const onHash = () => setToken(readTokenFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const load = useCallback(async () => {
    if (!token) { setPhase("missing"); return; }
    // Un lien mal formé est refusé sans même appeler le serveur
    if (!isWellFormedToken(token)) { setPhase("invalid"); return; }
    setPhase("loading");
    try {
      const { data, error } = await supabase.rpc("get_survey", { p_token: token });
      if (error) {
        setPhase(String(error.message).includes("invalid_link") ? "invalid" : "load_error");
        return;
      }
      setInfo(data);
      setDraft(draftFromAnswers(data.answers));
      if (data.state === "not_open") setPhase("not_open");
      else if (data.state === "closed") setPhase("closed");
      else setPhase(data.answers ? "view" : "form");
    } catch {
      setPhase("load_error");
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  // Place le focus sur le titre à chaque changement d'écran (lecteurs d'écran)
  useEffect(() => {
    if (phase !== "loading") titleRef.current?.focus({ preventScroll: false });
  }, [phase]);

  function update(field, value) {
    setDraft((d) => {
      const next = { ...d, [field]: value };
      // La case de recontact disparaît (et se décoche) sans « aide » ni « bureau »
      if (field === "q3" && !contactAllowed(value)) next.contact_ok = false;
      return next;
    });
    setErrors((e) => ({ ...e, [field]: undefined }));
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitError("");
    const found = validate(draft);
    setErrors(found);
    const firstInvalid = ["q1", "q2", "q3", "q4"].find((k) => found[k]);
    if (firstInvalid) {
      fieldRefs[firstInvalid].current?.focus();
      return;
    }

    setSubmitting(true);
    const payload = toPayload(draft);
    try {
      const { error } = await supabase.rpc("submit_survey", { p_token: token, p_answers: payload });
      if (error) {
        const msg = String(error.message);
        if (msg.includes("invalid_link")) { setPhase("invalid"); return; }
        if (msg.includes("survey_closed")) { await load(); return; }
        if (msg.includes("invalid_answer")) {
          setSubmitError("Une réponse n'est pas acceptée. Vérifie le formulaire puis réessaie.");
          return;
        }
        // Erreur serveur ou réseau : la saisie reste à l'écran
        setSubmitError("Envoi impossible pour l'instant. Vérifie ta connexion puis réessaie : tes réponses sont conservées.");
        return;
      }
      setInfo((prev) => ({ ...prev, answers: payload }));
      setJustSaved(true);
      setPhase("view");
    } catch {
      setSubmitError("Envoi impossible pour l'instant. Vérifie ta connexion puis réessaie : tes réponses sont conservées.");
    } finally {
      setSubmitting(false);
    }
  }

  // ── États sans formulaire ──

  if (phase === "loading") {
    return (
      <Shell>
        <p role="status" className="py-16 text-center" style={{ color: C.green }}>Chargement…</p>
      </Shell>
    );
  }

  if (phase === "missing") {
    return (
      <Shell>
        <Title focusRef={titleRef}>{SURVEY_TITLE}</Title>
        <Notice>Utilise le lien personnel que tu as reçu.</Notice>
        <LostLink />
      </Shell>
    );
  }

  if (phase === "invalid") {
    return (
      <Shell>
        <Title focusRef={titleRef}>Lien non valide</Title>
        <Notice tone="error" role="alert">
          Ce lien n'est pas valide ou n'est plus actif. Vérifie que tu as copié le lien en entier.
        </Notice>
        <LostLink />
      </Shell>
    );
  }

  if (phase === "load_error") {
    return (
      <Shell>
        <Title focusRef={titleRef}>{SURVEY_TITLE}</Title>
        <Notice tone="error" role="alert">
          Impossible de charger la consultation. Vérifie ta connexion internet.
        </Notice>
        <PrimaryButton onClick={load}>Réessayer</PrimaryButton>
        <LostLink />
      </Shell>
    );
  }

  const firstName = info?.first_name || "";
  const reserved = (
    <Notice tone="warning">
      Ce lien est réservé à <strong>{firstName}</strong>. Ne le transfère pas.
    </Notice>
  );

  if (phase === "not_open") {
    return (
      <Shell>
        <Title focusRef={titleRef}>{SURVEY_TITLE}</Title>
        {reserved}
        <Notice>
          Bonjour {firstName}. La consultation ouvrira le <strong>{formatDay(info?.opens_at)}</strong>.
          Reviens sur ce même lien à partir de cette date.
        </Notice>
        <LostLink />
      </Shell>
    );
  }

  if (phase === "closed") {
    return (
      <Shell>
        <Title focusRef={titleRef}>{SURVEY_TITLE}</Title>
        <Notice>
          La consultation est close. Merci {firstName} !
          {info?.answers ? " Voici la réponse que tu as envoyée :" : " Aucune réponse n'a été enregistrée avec ce lien."}
        </Notice>
        {info?.answers && <Recap answers={info.answers} />}
      </Shell>
    );
  }

  if (phase === "view") {
    return (
      <Shell>
        <Title focusRef={titleRef}>{justSaved ? "Merci, ta réponse est enregistrée" : "Ta réponse est enregistrée"}</Title>
        {reserved}
        <p className="mb-4 text-[1rem] leading-relaxed">
          Tu peux la modifier avec ce même lien jusqu'au <strong>17 janvier 2027</strong>.
        </p>
        <Recap answers={info?.answers} />
        <SecondaryButton onClick={() => { setJustSaved(false); setPhase("form"); }}>
          Modifier ma réponse
        </SecondaryButton>
        <LostLink />
      </Shell>
    );
  }

  // ── Formulaire ──

  const showContact = contactAllowed(draft.q3);

  return (
    <Shell>
      <Title focusRef={titleRef}>{SURVEY_TITLE}</Title>
      <p className="mb-5 text-[1rem] leading-relaxed">{buildIntro(firstName)}</p>
      {reserved}

      <form onSubmit={handleSubmit} noValidate>
        <QuestionBlock id="q1" number={1} title={SURVEY_TEXTS.q1} required error={errors.q1}
          fieldsetRef={fieldRefs.q1}>
          {Q1_OPTIONS.map((o) => (
            <RadioChoice key={o.value} name="q1" option={o} checked={draft.q1 === o.value}
              onChange={(v) => update("q1", v)} />
          ))}
        </QuestionBlock>

        <QuestionBlock id="q2" number={2} title={SURVEY_TEXTS.q2} required error={errors.q2}
          fieldsetRef={fieldRefs.q2}>
          {Q2_OPTIONS.map((o) => (
            <RadioChoice key={o.value} name="q2" option={o} checked={draft.q2 === o.value}
              onChange={(v) => update("q2", v)} />
          ))}
        </QuestionBlock>

        <QuestionBlock id="q3" number={3} title={SURVEY_TEXTS.q3} required hint={SURVEY_TEXTS.q3Hint}
          error={errors.q3} fieldsetRef={fieldRefs.q3}>
          {Q3_OPTIONS.map((o) => (
            <CheckboxChoice key={o.value} name="q3" option={o} checked={draft.q3.includes(o.value)}
              onChange={(v) => update("q3", toggleQ3(draft.q3, v))}
              note={o.value === Q3_EXCLUSIVE ? "Décoche les autres réponses" : null} />
          ))}
          {showContact && (
            <label className={`${choiceClass} mt-1`}
              style={{ borderColor: draft.contact_ok ? C.green : "#d8d2c4", borderStyle: "dashed" }}>
              <input type="checkbox" name="contact_ok" checked={draft.contact_ok}
                onChange={(e) => update("contact_ok", e.target.checked)}
                className="w-5 h-5 shrink-0 rounded" style={{ accentColor: C.green }} />
              <span>
                {SURVEY_TEXTS.contactOk}
                <span className="block text-sm" style={{ color: C.green }}>Facultatif</span>
              </span>
            </label>
          )}
        </QuestionBlock>

        <QuestionBlock id="q4" number={4} title={SURVEY_TEXTS.q4} hint={SURVEY_TEXTS.q4Hint}
          error={errors.q4} fieldsetRef={fieldRefs.q4}>
          <label htmlFor="q4-input" className="sr-only">{SURVEY_TEXTS.q4}</label>
          <textarea id="q4-input" rows={4} maxLength={Q4_MAX_LENGTH} value={draft.q4}
            onChange={(e) => update("q4", e.target.value)}
            aria-describedby="q4-hint q4-count"
            className="w-full rounded-2xl border-2 bg-white px-4 py-3 text-[1rem] leading-relaxed
                       focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
            style={{ borderColor: "#d8d2c4", "--tw-ring-color": C.ink }} />
          <p id="q4-count" className="text-sm text-right" style={{ color: C.green }} aria-live="polite">
            {draft.q4.length} / {Q4_MAX_LENGTH}
          </p>
        </QuestionBlock>

        {submitError && <Notice tone="error" role="alert">{submitError}</Notice>}

        <PrimaryButton type="submit" disabled={submitting}>
          {submitting ? "Envoi en cours…" : "Envoyer ma réponse"}
        </PrimaryButton>

        {info?.answers && (
          <button type="button" onClick={() => { setDraft(draftFromAnswers(info.answers)); setErrors({}); setSubmitError(""); setPhase("view"); }}
            className="w-full mt-3 min-h-[48px] text-base underline focus:outline-none focus-visible:ring-4"
            style={{ color: C.ink, "--tw-ring-color": C.ink }}>
            Annuler les modifications
          </button>
        )}
      </form>

      <p className="mt-8 text-sm leading-relaxed" style={{ color: C.green }}>{SURVEY_TEXTS.privacy}</p>
      <LostLink />
    </Shell>
  );
}
