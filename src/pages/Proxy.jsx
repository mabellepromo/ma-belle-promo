// Page publique des procurations.
//   • /procuration#<token> : le membre choisit, signe, change, annule ou
//     refuse une procuration reçue. Le token est lu après « # » (jamais
//     envoyé au serveur web) puis transmis UNIQUEMENT dans le corps des appels
//     RPC (requêtes POST). Ouvrir la page n'enregistre rien.
//   • /procuration sans token : « Recevoir mon lien » par e-mail, réponse
//     toujours identique (on ne révèle jamais si une adresse est connue).
// Toutes les règles (plafond, délai, chaînes…) sont revérifiées par la base.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Helmet } from "react-helmet-async";
import { supabase } from "@/lib/supabase";
import {
  LINK_REQUEST_ANSWER, PROXY_COLORS as C, PROXY_CONTACT_EMAIL, PROXY_FONT_TEXT, PROXY_FONT_TITLE,
  assemblyLong, fillSignature, formatDate, formatDateTime, formatLongDate, formatTime,
  isWellFormedToken, proxyErrorMessage,
} from "@/lib/proxy";

const NETWORK_ERROR = "Action impossible pour l'instant. Vérifie ta connexion puis réessaie : ta saisie est conservée.";
const BORDER = "#d8d2c4";

// Lit le token dans le fragment d'URL (#…), sans jamais le journaliser
function readTokenFromHash() {
  try {
    return decodeURIComponent(window.location.hash.replace(/^#/, "")).trim();
  } catch {
    return "";
  }
}

// Mélange de Fisher-Yates (ordre aléatoire des alternatives)
function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Recherche sans accents ni majuscules
function normalize(text) {
  return (text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function placesLabel(n) {
  return n > 1 ? `${n} places` : "1 place";
}

// Déclenche l'envoi des e-mails en attente (confirmations). Sans effet sur
// l'écran : un échec ici ne doit jamais bloquer le membre.
function kickNotifications() {
  supabase.functions.invoke("proxy-mail", { body: { mode: "notify" } }).catch(() => undefined);
}

// ── Mise en page ────────────────────────────────────────────────────────────

function Shell({ children }) {
  return (
    <div className="min-h-screen" style={{ background: C.paper, color: C.ink, fontFamily: PROXY_FONT_TEXT }}>
      <Helmet>
        <title>Procuration · Ma Belle Promo</title>
        <meta name="robots" content="noindex, nofollow, noarchive" />
        <meta name="referrer" content="no-referrer" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;700&family=DM+Serif+Display&display=swap"
        />
        {/* Impression : A4, une page, marges 20 mm (haut/bas) et 15 mm (côtés) */}
        <style>{`
          @media print {
            @page { size: A4; margin: 20mm 15mm; }
            html, body { background: #fff !important; }
            .proxy-no-print { display: none !important; }
            .proxy-print-area { box-shadow: none !important; border-color: #999 !important; }
          }
        `}</style>
      </Helmet>
      <header className="proxy-no-print" style={{ background: C.ink }}>
        <div className="max-w-xl mx-auto px-5 py-4 flex items-center gap-3">
          <img src="/Logo Redesign1.webp" alt="" width="36" height="36"
            className="w-9 h-9 rounded-full object-cover" style={{ border: `2px solid ${C.amber}` }} />
          <p className="text-sm font-medium text-white">Ma Belle Promo · Procuration</p>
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
      style={{ fontFamily: PROXY_FONT_TITLE, color: C.ink }}>
      {children}
    </h1>
  );
}

function SectionTitle({ children }) {
  return (
    <h2 className="text-[1.35rem] leading-tight mt-10 mb-3" style={{ fontFamily: PROXY_FONT_TITLE, color: C.ink }}>
      {children}
    </h2>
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

function ContactLine() {
  return (
    <p className="proxy-no-print text-[0.95rem] mt-6" style={{ color: C.green }}>
      Une question ? Écris au Bureau :{" "}
      <a href={`mailto:${PROXY_CONTACT_EMAIL}`} className="underline font-medium" style={{ color: C.ink }}>
        {PROXY_CONTACT_EMAIL}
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

function SecondaryButton({ children, onClick, disabled }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className="w-full min-h-[52px] rounded-2xl px-5 text-base font-bold border-2 bg-white disabled:opacity-60
                 focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
      style={{ borderColor: C.green, color: C.ink, "--tw-ring-color": C.ink }}>
      {children}
    </button>
  );
}

function DangerLink({ children, onClick, disabled }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className="w-full min-h-[48px] text-base font-medium underline disabled:opacity-60
                 focus:outline-none focus-visible:ring-4"
      style={{ color: "#b42318", "--tw-ring-color": C.ink }}>
      {children}
    </button>
  );
}

// ── « Recevoir mon lien » (sans token) ──────────────────────────────────────

function RequestLink({ titleRef }) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState("idle"); // idle | sending | done | error
  const [fieldError, setFieldError] = useState("");

  async function handleSubmit(e) {
    e.preventDefault();
    const value = email.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
      setFieldError("Écris une adresse e-mail complète, par exemple prenom@exemple.com.");
      return;
    }
    setFieldError("");
    setStatus("sending");
    try {
      const { error } = await supabase.functions.invoke("proxy-mail", {
        body: { mode: "request_link", email: value },
      });
      setStatus(error ? "error" : "done");
    } catch {
      setStatus("error");
    }
  }

  return (
    <Shell>
      <Title focusRef={titleRef}>Recevoir mon lien de procuration</Title>
      <p className="mb-5 text-[1rem] leading-relaxed">
        Pour confier ta voix à un autre membre, il te faut ton lien personnel. Indique l'adresse e-mail
        que tu as donnée à l'association : nous t'y envoyons le lien.
      </p>

      {status === "done" ? (
        <Notice role="status">
          {LINK_REQUEST_ANSWER} Pense à regarder dans les courriers indésirables.
        </Notice>
      ) : (
        <form onSubmit={handleSubmit} noValidate>
          <label htmlFor="request-email" className="block text-[1rem] font-bold mb-2">Ton adresse e-mail</label>
          <input id="request-email" type="email" autoComplete="email" inputMode="email" value={email}
            onChange={(e) => { setEmail(e.target.value); setFieldError(""); }}
            aria-invalid={fieldError ? "true" : undefined}
            aria-describedby={fieldError ? "request-email-error" : undefined}
            className="w-full min-h-[56px] rounded-2xl border-2 bg-white px-4 text-[1rem] mb-2
                       focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
            style={{ borderColor: fieldError ? "#b42318" : BORDER, "--tw-ring-color": C.ink }} />
          {fieldError && (
            <p id="request-email-error" className="text-sm font-bold mb-3" style={{ color: "#b42318" }}>{fieldError}</p>
          )}
          {status === "error" && <Notice tone="error" role="alert">{NETWORK_ERROR}</Notice>}
          <div className="mt-3">
            <PrimaryButton type="submit" disabled={status === "sending"}>
              {status === "sending" ? "Envoi en cours…" : "Recevoir mon lien"}
            </PrimaryButton>
          </div>
        </form>
      )}

      <p className="text-[0.95rem] mt-6 leading-relaxed" style={{ color: C.green }}>
        Aucune adresse e-mail enregistrée, ou plus accès à celle-ci ? Écris à{" "}
        <a href={`mailto:${PROXY_CONTACT_EMAIL}`} className="underline font-medium" style={{ color: C.ink }}>
          {PROXY_CONTACT_EMAIL}
        </a>.
      </p>
    </Shell>
  );
}

// ── Récapitulatif imprimable ────────────────────────────────────────────────

function ProxyRecap({ info, proxy }) {
  const a = info.assembly;
  const rows = [
    { k: "Mandant", v: info.full_name },
    { k: "Mandataire", v: proxy.holder_name },
    { k: "Assemblée", v: `${assemblyLong(a.type)} du ${formatLongDate(a.starts_at)} à ${formatTime(a.starts_at)} (heure de Lomé)` },
    { k: "Référence", v: proxy.reference },
    { k: proxy.source === "paper" ? "Reçue le" : "Signée le", v: formatDateTime(proxy.signed_at) },
    { k: "Modifiable jusqu'au", v: formatDateTime(a.deadline) },
  ];
  return (
    <section className="proxy-print-area rounded-2xl bg-white border-2 mb-6" style={{ borderColor: BORDER }}
      aria-label="Récapitulatif de ta procuration">
      <dl className="divide-y" style={{ borderColor: BORDER }}>
        {rows.map((r) => (
          <div key={r.k} className="px-4 py-3">
            <dt className="text-sm" style={{ color: C.green }}>{r.k}</dt>
            <dd className="text-[1rem] font-medium break-words">{r.v}</dd>
          </div>
        ))}
      </dl>
      {proxy.signed_text && (
        <div className="px-4 py-4 border-t" style={{ borderColor: BORDER }}>
          <p className="text-[0.95rem] leading-relaxed italic">« {proxy.signed_text} »</p>
          <p className="text-sm mt-2" style={{ color: C.green }}>
            {proxy.source === "paper" ? "Procuration papier saisie par le Bureau" : `Signé en ligne : ${proxy.signed_name}`}
          </p>
        </div>
      )}
    </section>
  );
}

// ── Procurations reçues ─────────────────────────────────────────────────────

function ReceivedSection({ info, busy, onDecline, readOnly }) {
  const received = info.received || [];
  if (received.length === 0) return null;
  return (
    <section className="proxy-no-print" aria-labelledby="received-title">
      <SectionTitle><span id="received-title">Procurations que tu as reçues</span></SectionTitle>
      <p className="text-[0.95rem] mb-3 leading-relaxed">
        Tu représenteras ces membres à l'assemblée. Si tu ne peux pas être présent(e), sur place ou en ligne,
        refuse leur procuration{readOnly ? "" : ` avant le ${formatDateTime(info.assembly.deadline)}`} : ils
        seront prévenus.
      </p>
      <ul className="flex flex-col gap-3">
        {received.map((r) => (
          <li key={r.id} className="rounded-2xl border-2 bg-white px-4 py-3 flex flex-wrap items-center gap-3"
            style={{ borderColor: BORDER }}>
            <div className="flex-1 min-w-[10rem]">
              <p className="font-bold">{r.grantor_name}</p>
              <p className="text-sm" style={{ color: C.green }}>Référence {r.reference}</p>
            </div>
            {!readOnly && (
              <button type="button" disabled={busy} onClick={() => onDecline(r)}
                className="min-h-[48px] rounded-xl border-2 px-4 font-bold bg-white disabled:opacity-60
                           focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
                style={{ borderColor: "#b42318", color: "#b42318", "--tw-ring-color": C.ink }}
                aria-label={`Refuser la procuration de ${r.grantor_name}`}>
                Refuser
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── Écran « Choisir » ───────────────────────────────────────────────────────

function MemberButton({ member, isCurrent, onPick }) {
  const disabled = member.status !== "available" || isCurrent;
  const right = isCurrent
    ? "Ton mandataire actuel"
    : member.status === "available"
      ? placesLabel(member.places)
      : member.status === "full" ? "Complet" : "Non disponible";
  return (
    <li>
      <button type="button" disabled={disabled} onClick={() => onPick(member)}
        aria-disabled={disabled}
        className="w-full min-h-[56px] rounded-2xl border-2 px-4 py-3 flex items-center justify-between gap-3
                   text-left focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2
                   disabled:cursor-not-allowed"
        style={{
          borderColor: disabled ? BORDER : C.green,
          background: disabled ? "#efebe3" : "#ffffff",
          color: disabled ? "#5b5b57" : C.ink,
          "--tw-ring-color": C.ink,
        }}>
        <span className="font-medium">{member.name}</span>
        <span className="text-sm shrink-0 font-bold" style={{ color: disabled ? "#5b5b57" : C.green }}>{right}</span>
      </button>
    </li>
  );
}

function ChooseScreen({ info, titleRef, notice, alternatives, onPick, onBack }) {
  const [query, setQuery] = useState("");
  const members = info.members || [];
  const currentKey = info.my_proxy?.holder_key || null;
  const q = normalize(query);
  const filtered = q ? members.filter((m) => normalize(m.name).includes(q)) : members;
  const available = members.filter((m) => m.status === "available" && m.key !== currentKey);

  // Membre recherché complet → alternatives en ordre aléatoire (fixé par recherche)
  const fullMatch = q ? filtered.find((m) => m.status === "full") : null;
  const randomAlternatives = useMemo(
    () => shuffle(members.filter((m) => m.status === "available" && m.key !== currentKey)),
    // Un nouveau tirage à chaque nouvelle recherche ou nouvelle liste
    [members, currentKey, fullMatch?.key],
  );

  return (
    <Shell>
      <Title focusRef={titleRef}>{info.my_proxy ? "Changer de mandataire" : "Choisir ton mandataire"}</Title>
      <Notice>
        Tu peux participer en ligne ? Alors tu n'as pas besoin de procuration.
      </Notice>
      <p className="mb-5 text-[1rem] leading-relaxed">
        Choisis le membre qui te représentera à l'{assemblyLong(info.assembly.type)} du{" "}
        <strong>{formatLongDate(info.assembly.starts_at)}</strong>. Il doit être présent, sur place ou en ligne.
        Chaque membre peut recevoir au plus {info.assembly.max_per_holder} procurations.
      </p>

      {notice && <Notice tone="warning" role="alert">{notice}</Notice>}

      {alternatives && alternatives.length > 0 && (
        <div className="mb-6">
          <p className="font-bold mb-2">Tu peux choisir parmi :</p>
          <ul className="flex flex-col gap-2">
            {alternatives.map((m) => <MemberButton key={m.key} member={m} isCurrent={false} onPick={onPick} />)}
          </ul>
        </div>
      )}

      {available.length === 0 ? (
        <Notice tone="warning" role="status">
          Plus aucun membre n'est disponible pour recevoir une procuration. Écris au Bureau :{" "}
          <a href={`mailto:${PROXY_CONTACT_EMAIL}`} className="underline font-medium">{PROXY_CONTACT_EMAIL}</a>.
        </Notice>
      ) : (
        <>
          <label htmlFor="member-search" className="block text-[1rem] font-bold mb-2">Rechercher un membre par son nom</label>
          <input id="member-search" type="search" value={query} onChange={(e) => setQuery(e.target.value)}
            autoComplete="off" aria-describedby="member-search-count"
            className="w-full min-h-[56px] rounded-2xl border-2 bg-white px-4 text-[1rem] mb-2
                       focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
            style={{ borderColor: BORDER, "--tw-ring-color": C.ink }} />
          <p id="member-search-count" className="text-sm mb-4" style={{ color: C.green }} aria-live="polite">
            {filtered.length} membre{filtered.length > 1 ? "s" : ""}
          </p>

          {fullMatch && (
            <div className="mb-5">
              <Notice tone="warning" role="status">
                {fullMatch.name} a déjà reçu le nombre maximal de procurations. Tu peux choisir parmi :
              </Notice>
              <ul className="flex flex-col gap-2">
                {randomAlternatives.map((m) => <MemberButton key={m.key} member={m} isCurrent={false} onPick={onPick} />)}
              </ul>
            </div>
          )}

          <ul className="flex flex-col gap-2" aria-label="Membres">
            {filtered.map((m) => (
              <MemberButton key={m.key} member={m} isCurrent={m.key === currentKey} onPick={onPick} />
            ))}
          </ul>
        </>
      )}

      {onBack && (
        <div className="mt-6">
          <SecondaryButton onClick={onBack}>Retour sans rien changer</SecondaryButton>
        </div>
      )}
      <ContactLine />
    </Shell>
  );
}

// ── Écran « Signer » ────────────────────────────────────────────────────────

function SignScreen({ info, holder, titleRef, busy, error, onSign, onBack }) {
  const [confirmed, setConfirmed] = useState(false);
  const [name, setName] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const text = fillSignature(info.signature_template, holder.name);

  function handleSubmit(e) {
    e.preventDefault();
    const errors = {};
    if (!confirmed) errors.confirmed = "Coche la case pour confirmer.";
    if (name.trim().length < 3) errors.name = "Écris ton nom complet.";
    setFieldErrors(errors);
    if (Object.keys(errors).length === 0) onSign(name.trim());
  }

  return (
    <Shell>
      <Title focusRef={titleRef}>Signer ta procuration</Title>
      <section className="rounded-2xl bg-white border-2 px-4 py-4 mb-6" style={{ borderColor: BORDER }}
        aria-label="Texte de la procuration">
        <p className="text-[1rem] leading-relaxed">{text}</p>
      </section>
      <p className="text-sm mb-5 leading-relaxed" style={{ color: C.green }}>
        Aucune consigne de vote n'est demandée ni enregistrée.
      </p>

      <form onSubmit={handleSubmit} noValidate>
        <label className="flex items-start gap-3 min-h-[56px] rounded-2xl border-2 bg-white px-4 py-3 cursor-pointer mb-1
                          has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-[#0a1f12] has-[:focus-visible]:ring-offset-2"
          style={{ borderColor: fieldErrors.confirmed ? "#b42318" : confirmed ? C.green : BORDER }}>
          <input type="checkbox" checked={confirmed}
            onChange={(e) => { setConfirmed(e.target.checked); setFieldErrors((f) => ({ ...f, confirmed: undefined })); }}
            aria-describedby={fieldErrors.confirmed ? "confirm-error" : undefined}
            className="w-5 h-5 mt-0.5 shrink-0 rounded" style={{ accentColor: C.green }} />
          <span className="font-bold">Je confirme cette procuration</span>
        </label>
        {fieldErrors.confirmed && (
          <p id="confirm-error" className="text-sm font-bold mb-3" style={{ color: "#b42318" }}>{fieldErrors.confirmed}</p>
        )}

        <label htmlFor="signed-name" className="block text-[1rem] font-bold mt-4 mb-2">Ton nom complet</label>
        <input id="signed-name" type="text" autoComplete="name" value={name} maxLength={120}
          onChange={(e) => { setName(e.target.value); setFieldErrors((f) => ({ ...f, name: undefined })); }}
          aria-invalid={fieldErrors.name ? "true" : undefined}
          aria-describedby={fieldErrors.name ? "signed-name-error" : undefined}
          className="w-full min-h-[56px] rounded-2xl border-2 bg-white px-4 text-[1rem] mb-2
                     focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
          style={{ borderColor: fieldErrors.name ? "#b42318" : BORDER, "--tw-ring-color": C.ink }} />
        {fieldErrors.name && (
          <p id="signed-name-error" className="text-sm font-bold mb-3" style={{ color: "#b42318" }}>{fieldErrors.name}</p>
        )}

        {error && <Notice tone="error" role="alert">{error}</Notice>}

        <div className="flex flex-col gap-3 mt-4">
          <PrimaryButton type="submit" disabled={busy}>{busy ? "Enregistrement…" : "Signer et envoyer"}</PrimaryButton>
          <SecondaryButton onClick={onBack} disabled={busy}>Retour au choix</SecondaryButton>
        </div>
      </form>
      <ContactLine />
    </Shell>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export default function Proxy() {
  const [token, setToken] = useState(readTokenFromHash);
  // missing | loading | invalid | load_error | ready
  const [phase, setPhase] = useState("loading");
  // home | choose | sign (écran à l'intérieur de « ready »)
  const [screen, setScreen] = useState("home");
  const [info, setInfo] = useState(null);
  const [holder, setHolder] = useState(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [chooseNotice, setChooseNotice] = useState("");
  const [alternatives, setAlternatives] = useState(null);
  const [flash, setFlash] = useState("");

  const titleRef = useRef(null);

  // Le token peut changer si un autre lien est collé dans le même onglet
  useEffect(() => {
    const onHash = () => setToken(readTokenFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const load = useCallback(async ({ keepScreen = false } = {}) => {
    if (!token) { setPhase("missing"); return null; }
    // Un lien mal formé est refusé sans même appeler le serveur
    if (!isWellFormedToken(token)) { setPhase("invalid"); return null; }
    if (!keepScreen) setPhase("loading");
    try {
      const { data, error } = await supabase.rpc("get_proxy_form", { p_token: token });
      if (error) { setPhase("load_error"); return null; }
      if (!data?.ok) { setPhase("invalid"); return null; }
      setInfo(data);
      setPhase("ready");
      return data;
    } catch {
      setPhase("load_error");
      return null;
    }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  // Focus sur le titre à chaque changement d'écran (lecteurs d'écran)
  useEffect(() => {
    if (phase !== "loading") titleRef.current?.focus({ preventScroll: false });
    window.scrollTo({ top: 0 });
  }, [phase, screen]);

  function goChoose(notice = "", alts = null) {
    setChooseNotice(notice);
    setAlternatives(alts);
    setActionError("");
    setFlash("");
    setScreen("choose");
  }

  // Réponse « métier » de la base : met à jour l'écran selon le code
  async function handleBusinessError(result) {
    const code = result?.code;
    if (code === "INVALID_LINK") { setPhase("invalid"); return; }
    if (code === "HOLDER_FULL" || code === "HOLDER_UNAVAILABLE") {
      const fresh = await load({ keepScreen: true });
      const alts = result.available || [];
      const who = result.holder_name || holder?.name || "Ce membre";
      const msg = code === "HOLDER_FULL"
        ? `Place prise entre-temps : ${who} a déjà reçu le nombre maximal de procurations.` +
          (alts.length ? "" : " Plus aucun membre n'est disponible : écris au Bureau.")
        : proxyErrorMessage(code);
      if (fresh?.state === "open") goChoose(msg, alts.length ? alts : null);
      else setScreen("home");
      return;
    }
    if (["DEADLINE_PASSED", "NOT_OPEN", "CANCELLED", "GRANTOR_NOT_ELIGIBLE", "GRANTOR_HOLDS_PROXIES",
         "NO_ACTIVE_PROXY"].includes(code)) {
      await load({ keepScreen: true });
      setFlash(proxyErrorMessage(code));
      setScreen("home");
      return;
    }
    setActionError(proxyErrorMessage(code));
  }

  async function handleSign(signedName) {
    setBusy(true);
    setActionError("");
    try {
      const { data, error } = await supabase.rpc("submit_proxy", {
        p_token: token, p_holder: holder.key, p_signed_name: signedName,
      });
      if (error) { setActionError(NETWORK_ERROR); return; }
      if (!data?.ok) { await handleBusinessError(data); return; }
      kickNotifications();
      await load({ keepScreen: true });
      setFlash(data.unchanged ? "Ce membre était déjà ton mandataire : rien n'a changé." :
        "Ta procuration est enregistrée. Un e-mail de confirmation t'est envoyé.");
      setScreen("home");
    } catch {
      setActionError(NETWORK_ERROR);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    if (!window.confirm("Annuler ta procuration ? Ton mandataire sera prévenu.")) return;
    setBusy(true);
    setActionError("");
    try {
      const { data, error } = await supabase.rpc("cancel_proxy", { p_token: token });
      if (error) { setActionError(NETWORK_ERROR); return; }
      if (!data?.ok) { await handleBusinessError(data); return; }
      kickNotifications();
      await load({ keepScreen: true });
      setFlash("Ta procuration est annulée. Un e-mail de confirmation t'est envoyé.");
      setScreen("home");
    } catch {
      setActionError(NETWORK_ERROR);
    } finally {
      setBusy(false);
    }
  }

  async function handleDecline(received) {
    if (!window.confirm(`Refuser la procuration de ${received.grantor_name} ? Ce membre sera prévenu.`)) return;
    setBusy(true);
    setActionError("");
    try {
      const { data, error } = await supabase.rpc("decline_proxy", { p_token: token, p_proxy: received.id });
      if (error) { setActionError(NETWORK_ERROR); return; }
      if (!data?.ok) { await handleBusinessError(data); return; }
      kickNotifications();
      await load({ keepScreen: true });
      setFlash(`Tu as refusé la procuration de ${received.grantor_name}. Ce membre est prévenu.`);
      setScreen("home");
    } catch {
      setActionError(NETWORK_ERROR);
    } finally {
      setBusy(false);
    }
  }

  // ── États sans données ──

  if (phase === "missing") return <RequestLink titleRef={titleRef} />;

  if (phase === "loading") {
    return (
      <Shell>
        <p role="status" className="py-16 text-center" style={{ color: C.green }}>Chargement…</p>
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
        <p className="text-[1rem] leading-relaxed">
          Tu peux recevoir ton lien par e-mail sur{" "}
          <a href="/procuration" className="underline font-medium" style={{ color: C.ink }}>la page Procuration</a>.
        </p>
        <ContactLine />
      </Shell>
    );
  }

  if (phase === "load_error") {
    return (
      <Shell>
        <Title focusRef={titleRef}>Procuration</Title>
        <Notice tone="error" role="alert">Impossible de charger la page. Vérifie ta connexion internet.</Notice>
        <PrimaryButton onClick={() => load()}>Réessayer</PrimaryButton>
        <ContactLine />
      </Shell>
    );
  }

  // ── Données chargées ──

  const a = info.assembly;
  const firstName = info.first_name;
  const mine = info.my_proxy;
  const holdsProxies = (info.received || []).length > 0;
  const open = info.state === "open";

  const reserved = (
    <Notice tone="warning">
      Ce lien est réservé à <strong>{firstName}</strong>. Ne le transfère pas.
    </Notice>
  );

  if (open && screen === "choose") {
    return (
      <ChooseScreen info={info} titleRef={titleRef} notice={chooseNotice} alternatives={alternatives}
        onPick={(m) => { setHolder(m); setActionError(""); setScreen("sign"); }}
        onBack={mine ? () => setScreen("home") : null} />
    );
  }

  if (open && screen === "sign" && holder) {
    return (
      <SignScreen info={info} holder={holder} titleRef={titleRef} busy={busy} error={actionError}
        onSign={handleSign} onBack={() => goChoose()} />
    );
  }

  const assemblyLine = (
    <p className="mb-5 text-[1rem] leading-relaxed">
      Bonjour {firstName}. L'{assemblyLong(a.type)} de MBP a lieu le <strong>{formatLongDate(a.starts_at)}</strong>{" "}
      à <strong>{formatTime(a.starts_at)}</strong> (heure de Lomé){a.place ? `, ${a.place}` : ""}.
    </p>
  );

  // Assemblée annulée
  if (info.state === "cancelled") {
    return (
      <Shell>
        <Title focusRef={titleRef}>Procuration</Title>
        <Notice role="status">Cette assemblée est annulée. Aucune procuration n'est nécessaire.</Notice>
        <ContactLine />
      </Shell>
    );
  }

  // Pas encore ouvert
  if (info.state === "not_open") {
    return (
      <Shell>
        <Title focusRef={titleRef}>Procuration</Title>
        {assemblyLine}
        {reserved}
        <Notice role="status">
          Les procurations ne sont pas encore ouvertes
          {a.opens_at ? <> : elles le seront à partir du <strong>{formatDateTime(a.opens_at)}</strong></> : null}.
          Reviens sur ce même lien.
        </Notice>
        <ContactLine />
      </Shell>
    );
  }

  // Délai dépassé : lecture seule
  if (info.state === "closed") {
    return (
      <Shell>
        <Title focusRef={titleRef}>Procuration</Title>
        {assemblyLine}
        <Notice role="status">
          La date limite ({formatDateTime(a.deadline)}) est passée : les procurations ne peuvent plus être données,
          modifiées ou refusées.
        </Notice>
        {mine ? (
          <>
            <p className="font-bold mb-3">Ta procuration enregistrée :</p>
            <ProxyRecap info={info} proxy={mine} />
            <div className="proxy-no-print">
              <SecondaryButton onClick={() => window.print()}>Imprimer</SecondaryButton>
            </div>
          </>
        ) : (
          <p className="mb-4">Aucune procuration n'a été donnée avec ce lien.</p>
        )}
        <ReceivedSection info={info} busy readOnly onDecline={() => undefined} />
        <ContactLine />
      </Shell>
    );
  }

  // Ouvert : écran d'accueil (confirmation, ou point de départ)
  return (
    <Shell>
      <Title focusRef={titleRef}>{mine ? "Ta procuration est enregistrée" : "Confier ta voix"}</Title>
      {flash && <Notice role="status">{flash}</Notice>}
      {actionError && <Notice tone="error" role="alert">{actionError}</Notice>}
      {assemblyLine}
      <div className="proxy-no-print">{reserved}</div>

      {mine ? (
        <>
          <ProxyRecap info={info} proxy={mine} />
          <div className="proxy-no-print flex flex-col gap-3">
            <PrimaryButton onClick={() => goChoose()} disabled={busy}>Changer de mandataire</PrimaryButton>
            <SecondaryButton onClick={() => window.print()} disabled={busy}>Imprimer</SecondaryButton>
            <DangerLink onClick={handleCancel} disabled={busy}>Annuler ma procuration</DangerLink>
          </div>
        </>
      ) : !info.eligible ? (
        <Notice tone="warning" role="status">Ta situation doit être vérifiée, contacte le Bureau.</Notice>
      ) : holdsProxies ? (
        <Notice tone="warning" role="status">
          Des membres t'ont confié leur procuration : tu les représenteras. Pour donner la tienne, refuse-les
          d'abord ci-dessous.
        </Notice>
      ) : (
        <>
          {info.last_ended?.status === "declined" && (
            <Notice tone="warning" role="status">
              {info.last_ended.holder_name} a refusé ta procuration. Tu peux choisir un autre membre.
            </Notice>
          )}
          <Notice>Tu peux participer en ligne ? Alors tu n'as pas besoin de procuration.</Notice>
          <p className="mb-5 text-[1rem] leading-relaxed">
            Si tu ne peux pas y participer, ni sur place ni en ligne, tu peux confier ta voix à un autre membre
            jusqu'au <strong>{formatDateTime(a.deadline)}</strong>.
          </p>
          <PrimaryButton onClick={() => goChoose()}>Choisir mon mandataire</PrimaryButton>
        </>
      )}

      <ReceivedSection info={info} busy={busy} onDecline={handleDecline} readOnly={false} />
      <p className="proxy-no-print text-sm mt-8" style={{ color: C.green }}>
        Modifiable jusqu'au {formatDate(a.deadline)} à {formatTime(a.deadline)} (heure de Lomé).
      </p>
      <ContactLine />
    </Shell>
  );
}
