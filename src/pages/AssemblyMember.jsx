// Page du membre pour une assemblée : /assemblee#<token>
//   • Même lien que la procuration (un seul lien par membre et par assemblée).
//   • Le token est lu après « # » (jamais envoyé au serveur web) puis transmis
//     UNIQUEMENT dans le corps des appels RPC. Ouvrir la page n'enregistre rien.
//   • Le membre lit l'ordre du jour et les documents, indique s'il vient sur
//     place ou en ligne, ou qu'il ne peut pas participer (→ procuration), et
//     peut poser une question écrite au Bureau.
//   • Pendant la séance (lot 4) : s'il est pointé présent, il vote ici, une
//     fois pour sa voix et une fois pour chaque procuration qu'il porte.
// Toutes les règles (statut, délais, limites) sont revérifiées par la base.

import { useCallback, useEffect, useRef, useState } from "react";
import { Helmet } from "react-helmet-async";
import { supabase } from "@/lib/supabase";
import {
  PROXY_COLORS as C, PROXY_CONTACT_EMAIL, PROXY_FONT_TEXT, PROXY_FONT_TITLE, assemblyLong, isWellFormedToken,
} from "@/lib/proxy";
import { MEMBER_VOTE_CHOICES, RESPONSE_LABELS, memberErrorMessage, whenLine } from "@/lib/assemblyConvene";
import { markdownToHtml } from "@/lib/assembly";

const NETWORK_ERROR = "Action impossible pour l'instant. Vérifie ta connexion puis réessaie : ta saisie est conservée.";
const VOTE_POLL_MS = 5000;
const BORDER = "#d8d2c4";

function readTokenFromHash() {
  try {
    return decodeURIComponent(window.location.hash.replace(/^#/, "")).trim();
  } catch {
    return "";
  }
}

// ── Mise en page ────────────────────────────────────────────────────────────

function Shell({ children }) {
  return (
    <div className="min-h-screen" style={{ background: C.paper, color: C.ink, fontFamily: PROXY_FONT_TEXT }}>
      <Helmet>
        <title>Assemblée · Ma Belle Promo</title>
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
          <p className="text-sm font-medium text-white">Ma Belle Promo · Assemblée</p>
        </div>
      </header>
      <main className="max-w-xl mx-auto px-5 pt-6 pb-16">{children}</main>
    </div>
  );
}

function Title({ children, focusRef }) {
  return (
    <h1 ref={focusRef} tabIndex={-1} className="text-[1.9rem] leading-tight mb-3 outline-none"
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
    <p className="text-[0.95rem] mt-8" style={{ color: C.green }}>
      Une question pratique ? Écris au Bureau :{" "}
      <a href={`mailto:${PROXY_CONTACT_EMAIL}`} className="underline font-medium" style={{ color: C.ink }}>
        {PROXY_CONTACT_EMAIL}
      </a>
    </p>
  );
}

// Bouton de réponse : grand, lisible, état « choisi » annoncé aux lecteurs d'écran
function ChoiceButton({ selected, disabled, onClick, children, hint }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={selected}
      className="w-full text-left rounded-2xl px-5 py-4 mb-3 border-2 transition-colors disabled:opacity-60
                 focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
      style={{
        background: selected ? C.green : "#ffffff",
        color: selected ? "#ffffff" : C.ink,
        borderColor: selected ? C.green : BORDER,
        "--tw-ring-color": C.ink,
      }}>
      <span className="block text-base font-bold">{selected ? "✓ " : ""}{children}</span>
      {hint && <span className="block text-sm mt-0.5" style={{ opacity: 0.85 }}>{hint}</span>}
    </button>
  );
}

// ── Vote en séance (lot 4) ──────────────────────────────────────────────────

// Une voix : la sienne ou celle d'un mandant. Choix puis confirmation (définitif).
function VoiceCard({ voice, secret, disabled, onVote }) {
  const [pending, setPending] = useState(null);
  const label = voice.is_proxy ? `Voix de ${voice.name || "[À compléter]"} (procuration)` : "Ta voix";
  const choiceLabel = (c) => MEMBER_VOTE_CHOICES.find(([k]) => k === c)?.[1] || c;

  return (
    <div className="rounded-2xl border-2 bg-white px-4 py-4 mb-3" style={{ borderColor: voice.voted ? C.green : BORDER }}>
      <p className="font-bold mb-2">{label}</p>
      {voice.voted ? (
        <p style={{ color: C.green }}>
          ✓ Vote enregistré
          {voice.choice ? ` : ${choiceLabel(voice.choice)}` : ""}
          {voice.channel === "paper" ? " (bulletin papier)" : ""}
          {voice.channel === "assisted" ? " (saisi par le scrutateur)" : ""}
        </p>
      ) : pending ? (
        <div>
          <p className="mb-3">
            Tu votes <strong>{choiceLabel(pending)}</strong> pour {voice.is_proxy ? `la voix de ${voice.name}` : "ta voix"}.
            Ce choix est définitif{secret ? " et personne ne pourra le voir" : ""}.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setPending(null)} disabled={disabled}
              className="min-h-[52px] rounded-xl border-2 font-bold focus:outline-none focus-visible:ring-4"
              style={{ borderColor: BORDER, color: C.ink, "--tw-ring-color": C.ink }}>
              Changer
            </button>
            <button type="button" disabled={disabled}
              onClick={async () => { if (await onVote(voice, pending)) setPending(null); }}
              className="min-h-[52px] rounded-xl font-bold text-white disabled:opacity-60 focus:outline-none focus-visible:ring-4"
              style={{ background: C.green, "--tw-ring-color": C.ink }}>
              Confirmer
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2" role="group" aria-label={label}>
          {MEMBER_VOTE_CHOICES.map(([key, text]) => (
            <button key={key} type="button" onClick={() => setPending(key)} disabled={disabled}
              className="min-h-[52px] rounded-xl border-2 font-bold disabled:opacity-60 focus:outline-none focus-visible:ring-4"
              style={{ borderColor: C.green, color: C.ink, "--tw-ring-color": C.ink }}>
              {text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Section de vote : se met à jour toute seule pendant la séance. Lire n'écrit rien.
function VoteSection({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const load = useCallback(async () => {
    const { data: d, error: e } = await supabase.rpc("get_assembly_vote", { p_token: token });
    if (e) { setError(NETWORK_ERROR); return; }
    setError(null);
    setData(d);
  }, [token]);

  useEffect(() => { load(); }, [load]);
  const live = data?.ok && data.session_status === "open";
  useEffect(() => {
    if (!live) return undefined;
    const id = setInterval(() => { if (document.visibilityState === "visible") load(); }, VOTE_POLL_MS);
    return () => clearInterval(id);
  }, [live, load]);

  async function vote(voice, choice) {
    setBusy(true);
    setMessage(null);
    try {
      const { data: d, error: e } = await supabase.rpc("submit_assembly_vote", {
        p_token: token, p_vote_id: data.vote.id, p_voice_id: voice.voice_id, p_choice: choice,
      });
      if (e) throw new Error("network");
      if (!d?.ok) {
        setMessage({ tone: d?.code === "ALREADY_VOTED" ? "info" : "error", text: memberErrorMessage(d?.code) });
      } else {
        setMessage({ tone: "info", text: "Ton vote est enregistré." });
      }
      await load();
      return true;
    } catch {
      setMessage({ tone: "error", text: NETWORK_ERROR });
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!data?.ok) {
    return error ? <Notice tone="error" role="alert">{error}</Notice> : null;
  }
  const v = data.vote;
  const results = data.results || [];

  return (
    <section aria-labelledby="vote-title" className="mb-6">
      {live && (
        <>
          <SectionTitle><span id="vote-title">Vote en séance</span></SectionTitle>
          {error && <Notice tone="error" role="alert">{error}</Notice>}
          <div aria-live="polite">
            {message && <Notice tone={message.tone} role={message.tone === "error" ? "alert" : undefined}>{message.text}</Notice>}
          </div>
          {!data.present && (
            <Notice tone="warning">
              Pour voter ici, tu dois être pointé présent par le secrétaire de séance (à l'accueil, ou à l'appel si tu
              participes en ligne). Cette page se met à jour toute seule.
            </Notice>
          )}
          {data.present && !v && (
            <Notice>Aucun vote en ligne n'est ouvert pour l'instant. Cette page se met à jour toute seule.</Notice>
          )}
          {v && (
            <div className="rounded-2xl px-4 py-4 mb-4" style={{ background: "#ffffff", border: `2px solid ${C.amber}` }}>
              <p className="text-sm font-medium" style={{ color: C.green }}>
                Vote en cours{v.secret ? " · vote secret : personne ne peut voir ton choix" : " · vote public"}
              </p>
              <p className="text-lg font-bold mt-1">Résolution n° {v.numero} — {v.libelle}</p>
              {v.text_exact && (
                <details className="mt-2" open>
                  <summary className="cursor-pointer font-medium">Texte exact mis au vote</summary>
                  <p className="whitespace-pre-wrap mt-1 leading-relaxed">{v.text_exact}</p>
                </details>
              )}
            </div>
          )}
          {v && v.box_closed && <Notice tone="warning">L'urne est fermée : le résultat va être proclamé.</Notice>}
          {v && !v.box_closed && data.present && v.voices.length === 0 && (
            <Notice tone="warning">Ce vote a été ouvert avant ton pointage : tu ne votes pas sur cette résolution.</Notice>
          )}
          {v && !v.box_closed && v.voices.map((voice) => (
            <VoiceCard key={voice.voice_id} voice={voice} secret={v.secret} disabled={busy || !data.present} onVote={vote} />
          ))}
        </>
      )}
      {results.length > 0 && (
        <>
          <SectionTitle>Résultats des votes</SectionTitle>
          <ul className="space-y-2">
            {results.map((r) => (
              <li key={r.numero} className="rounded-xl bg-white border px-4 py-3" style={{ borderColor: BORDER }}>
                <p className="font-bold">
                  Résolution n° {r.numero} — {r.adopted ? "adoptée" : "rejetée"}
                </p>
                <p className="text-sm mt-0.5">{r.libelle}</p>
                {r.explanation && <p className="text-sm mt-1" style={{ color: C.green }}>{r.explanation}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export default function AssemblyMember() {
  const [token] = useState(readTokenFromHash);
  const [page, setPage] = useState(null);       // réponse de get_assembly_page
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null); // { tone, text }
  const [question, setQuestion] = useState("");
  const titleRef = useRef(null);

  const load = useCallback(async () => {
    if (!isWellFormedToken(token)) {
      setPage({ ok: false, code: "INVALID_LINK" });
      return;
    }
    setLoadError(null);
    const { data, error } = await supabase.rpc("get_assembly_page", { p_token: token });
    if (error) { setLoadError(NETWORK_ERROR); return; }
    setPage(data);
  }, [token]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (page) titleRef.current?.focus(); }, [page?.ok]);

  async function respond(choice) {
    setBusy(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.rpc("submit_assembly_response", { p_token: token, p_choice: choice });
      if (error) throw new Error("network");
      if (!data?.ok) {
        setMessage({ tone: "error", text: memberErrorMessage(data?.code) });
      } else {
        setMessage({
          tone: "info",
          text: choice === "absent"
            ? "C'est noté. Tu peux confier ta voix à un autre membre avec le bouton ci-dessous."
            : `C'est noté : ${RESPONSE_LABELS[choice].toLowerCase()}. Tu peux changer d'avis jusqu'au début de l'assemblée.`,
        });
        await load();
      }
    } catch {
      setMessage({ tone: "error", text: NETWORK_ERROR });
    } finally {
      setBusy(false);
    }
  }

  async function sendQuestion(e) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.rpc("submit_assembly_question", { p_token: token, p_question: question });
      if (error) throw new Error("network");
      if (!data?.ok) {
        setMessage({ tone: "error", text: memberErrorMessage(data?.code) });
      } else {
        setQuestion("");
        setMessage({ tone: "info", text: "Ta question est transmise au Bureau." });
        await load();
      }
    } catch {
      setMessage({ tone: "error", text: NETWORK_ERROR });
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <Shell>
        <Title focusRef={titleRef}>Chargement impossible</Title>
        <Notice tone="error" role="alert">{loadError}</Notice>
        <button type="button" onClick={load} className="underline font-medium">Réessayer</button>
      </Shell>
    );
  }

  if (!page) {
    return <Shell><p role="status">Chargement…</p></Shell>;
  }

  if (!page.ok) {
    return (
      <Shell>
        <Title focusRef={titleRef}>Lien non valide</Title>
        <Notice tone="error" role="alert">{memberErrorMessage(page.code)}</Notice>
        <p className="leading-relaxed">
          Vérifie que tu as bien ouvert le lien complet reçu par e-mail ou par WhatsApp. Si le problème
          persiste, demande un nouveau lien au Bureau.
        </p>
        <ContactLine />
      </Shell>
    );
  }

  const { assembly, state, response, my_proxy: myProxy } = page;
  const canAct = state === "OK";
  const choice = response?.choice || null;
  // Lot 5 : après l'assemblée, le compte rendu publié par le Bureau passe en tête
  const report = page.documents.find((d) => d.kind === "members_report") || null;
  const otherDocs = page.documents.filter((d) => d !== report);

  return (
    <Shell>
      <p className="text-sm font-medium mb-1" style={{ color: C.green }}>Bonjour {page.first_name}</p>
      <Title focusRef={titleRef}>{assembly.title || assemblyLong(assembly.type)}</Title>
      <p className="leading-relaxed mb-1">
        {assemblyLong(assembly.type)} de l'association Ma Belle Promo
        {assembly.starts_at ? `, ${whenLine(assembly.starts_at)}` : ""}.
      </p>
      {assembly.place && <p className="leading-relaxed mb-1">Lieu : {assembly.place}</p>}
      {assembly.visio_url && (
        <p className="leading-relaxed mb-1">
          En ligne :{" "}
          <a href={assembly.visio_url} target="_blank" rel="noopener noreferrer" className="underline font-medium break-all"
            style={{ color: C.green }}>
            lien de connexion
          </a>
        </p>
      )}

      <div aria-live="polite" className="mt-5">
        {message && <Notice tone={message.tone} role={message.tone === "error" ? "alert" : undefined}>{message.text}</Notice>}
      </div>

      {state === "CLOSED" && <VoteSection token={token} />}

      {state === "NOT_CONVENED" && (
        <Notice tone="warning">
          L'assemblée n'est pas encore convoquée. L'ordre du jour, les documents et les réponses seront disponibles
          ici dès l'envoi de la convocation.
        </Notice>
      )}
      {state === "CANCELLED" && <Notice tone="error">Cette assemblée est annulée.</Notice>}
      {state === "CLOSED" && !report && <Notice tone="warning">L'assemblée a commencé : les réponses sont closes.</Notice>}
      {report && (
        <>
          <SectionTitle>Compte rendu de l'assemblée</SectionTitle>
          {/* Contenu validé par le Bureau ; markdownToHtml échappe tout le HTML */}
          <div className="rounded-xl border bg-white px-4 py-3 text-[0.95rem] leading-relaxed assembly-doc"
            style={{ borderColor: BORDER }} dangerouslySetInnerHTML={{ __html: markdownToHtml(report.content) }} />
        </>
      )}

      {state !== "NOT_CONVENED" && (
        <>
          {!report && (
          <>
          <SectionTitle>Participeras-tu ?</SectionTitle>
          <ChoiceButton selected={choice === "onsite"} disabled={!canAct || busy} onClick={() => respond("onsite")}
            hint={assembly.place ? `À ${assembly.place}` : undefined}>
            Je viens sur place
          </ChoiceButton>
          <ChoiceButton selected={choice === "online"} disabled={!canAct || busy} onClick={() => respond("online")}
            hint="La participation en ligne a la même valeur qu'une présence sur place.">
            Je participe en ligne
          </ChoiceButton>
          <ChoiceButton selected={choice === "absent"} disabled={!canAct || busy} onClick={() => respond("absent")}
            hint="Tu pourras confier ta voix à un autre membre.">
            Je ne peux participer ni sur place ni en ligne
          </ChoiceButton>

          {myProxy && (
            <Notice>
              Tu as donné procuration à <strong>{myProxy.holder_name}</strong> (référence {myProxy.reference}).
              {(choice === "onsite" || choice === "online") &&
                " Si tu participes finalement, ta procuration ne sera pas utilisée : tu voteras toi-même."}
            </Notice>
          )}
          {(choice === "absent" || myProxy) && (
            <a href={`/procuration#${token}`}
              className="flex items-center justify-center w-full min-h-[56px] rounded-2xl px-5 text-base font-bold text-white
                         focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
              style={{ background: C.green, "--tw-ring-color": C.ink }}>
              {myProxy ? "Voir ou changer ma procuration" : "Donner ma procuration"}
            </a>
          )}
          </>
          )}

          <SectionTitle>Ordre du jour</SectionTitle>
          {page.agenda.length === 0 ? (
            <p>[À compléter]</p>
          ) : (
            <ol className="list-decimal pl-6 space-y-1.5 leading-relaxed">
              {page.agenda.map((item, i) => (
                <li key={i}>
                  {item.title}
                  {(item.speaker || item.duration_min) && (
                    <span className="text-sm" style={{ color: C.green }}>
                      {" "}({[item.speaker, item.duration_min ? `${item.duration_min} min` : null].filter(Boolean).join(", ")})
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}

          <SectionTitle>Documents</SectionTitle>
          {otherDocs.length === 0 ? (
            <p className="leading-relaxed">Aucun document n'est encore publié.</p>
          ) : (
            otherDocs.map((doc) => (
              <details key={doc.id} className="rounded-xl border mb-3 bg-white" style={{ borderColor: BORDER }}>
                <summary className="cursor-pointer px-4 py-3 font-bold">{doc.title}</summary>
                {/* Contenu validé par le Bureau ; markdownToHtml échappe tout le HTML */}
                <div className="px-4 pb-4 text-[0.95rem] leading-relaxed assembly-doc"
                  dangerouslySetInnerHTML={{ __html: markdownToHtml(doc.content) }} />
              </details>
            ))
          )}

          <SectionTitle>Une question pour le Bureau ?</SectionTitle>
          {page.questions.length > 0 && (
            <ul className="mb-4 space-y-2">
              {page.questions.map((q, i) => (
                <li key={i} className="rounded-xl bg-white border px-4 py-3 text-[0.95rem]" style={{ borderColor: BORDER }}>
                  <p className="whitespace-pre-wrap">{q.question}</p>
                  <p className="text-sm mt-1" style={{ color: C.green }}>
                    {q.status === "handled" ? "Prise en compte par le Bureau" : "Transmise au Bureau"}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {canAct && page.questions_left > 0 ? (
            <form onSubmit={sendQuestion}>
              <label htmlFor="question" className="block font-medium mb-1">
                Ta question écrite (elle sera lue par le Bureau avant la séance)
              </label>
              <textarea id="question" value={question} onChange={(e) => setQuestion(e.target.value)}
                rows={4} maxLength={2000} required minLength={3}
                className="w-full rounded-xl border-2 px-4 py-3 text-base bg-white focus:outline-none focus-visible:ring-4"
                style={{ borderColor: BORDER, "--tw-ring-color": C.green }} />
              <p className="text-sm mb-3" style={{ color: C.green }}>
                {question.length} / 2000 · encore {page.questions_left} question{page.questions_left > 1 ? "s" : ""} possible{page.questions_left > 1 ? "s" : ""}
              </p>
              <button type="submit" disabled={busy || question.trim().length < 3}
                className="w-full min-h-[56px] rounded-2xl px-5 text-base font-bold text-white disabled:opacity-60
                           focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-2"
                style={{ background: C.green, "--tw-ring-color": C.ink }}>
                Envoyer ma question
              </button>
            </form>
          ) : (
            canAct && <p>Tu as atteint la limite de 5 questions.</p>
          )}
        </>
      )}

      <p className="text-sm mt-10" style={{ color: C.green }}>
        Ce lien est personnel : ne le transfère pas. Le même lien ouvre ta procuration.
      </p>
      <ContactLine />
    </Shell>
  );
}
