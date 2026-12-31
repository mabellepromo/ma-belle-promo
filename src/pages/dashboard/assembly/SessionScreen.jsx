// Vue à projeter (lot 3) : grands caractères, fort contraste, AUCUNE donnée
// personnelle (ni nom, ni e-mail) — seulement des chiffres agrégés, le point
// en cours, le vote ouvert et les résultats des votes clos. La base ne renvoie
// rien d'autre à cette vue (fonction assembly_session_screen).

import { useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { VOTE_MODE_LABELS } from "../../../lib/assembly";
import { elapsedSince, formatElapsed, participationLine } from "../../../lib/assemblySession";

const POLL_MS = 4000;

export default function SessionScreen({ assemblyId, onClose }) {
  const [data, setData] = useState(null);
  const [offset, setOffset] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [stale, setStale] = useState(false);

  const load = useCallback(async () => {
    const { data: d, error } = await supabase.rpc("assembly_session_screen", { p_assembly_id: assemblyId });
    if (error) { setStale(true); return; }
    setData(d);
    setStale(false);
    setOffset(new Date(d.now).getTime() - Date.now());
  }, [assemblyId]);

  useEffect(() => {
    load();
    const id = window.setInterval(load, POLL_MS);
    return () => window.clearInterval(id);
  }, [load]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => { window.clearInterval(id); window.removeEventListener("keydown", onKey); };
  }, [onClose]);

  const c = data?.counts;
  const item = data?.current_item;
  const results = [...(data?.results || [])].reverse().slice(0, 3);

  return (
    <div className="fixed inset-0 z-[60] overflow-y-auto" style={{ background: "#0a1f12", color: "#f8f5ef" }}
      role="dialog" aria-modal="true" aria-label="Vue à projeter">
      <button type="button" onClick={onClose} aria-label="Fermer la vue à projeter"
        className="absolute top-4 right-4 p-2 rounded-full hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-[#f0a030]">
        <X className="w-7 h-7" aria-hidden="true" />
      </button>
      {!data ? (
        <p className="p-10 text-2xl">Chargement…</p>
      ) : (
        <div className="max-w-6xl mx-auto px-6 py-10 space-y-8">
          <header>
            <p className="text-xl" style={{ color: "#f0a030" }}>
              {data.type === "extraordinaire" ? "Assemblée Générale Extraordinaire" : "Assemblée Générale Ordinaire"}
            </p>
            <h1 className="text-4xl sm:text-5xl" style={{ fontFamily: "'DM Serif Display', Georgia, serif" }}>{data.title}</h1>
            {stale && <p className="text-lg mt-2" style={{ color: "#f0a030" }}>Connexion interrompue : chiffres de la dernière actualisation.</p>}
          </header>

          <section aria-label="Quorum" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              ["Présents", c.present, `${c.onsite} sur place · ${c.online} en ligne`],
              ["Représentés", c.represented, "procurations valables"],
              ["Voix", c.voices, "présents + représentés"],
              ["Quorum", c.second_convocation ? "Sans quorum" : (c.reached ? "Atteint" : "Non atteint"),
                c.second_convocation ? "2e convocation" : `${c.required ?? "?"} requis sur ${c.base}`],
            ].map(([label, value, sub]) => (
              <div key={label} className="rounded-2xl p-5" style={{ background: "rgba(248,245,239,0.08)" }}>
                <p className="text-lg opacity-80">{label}</p>
                <p className="text-5xl font-bold tabular-nums">{value}</p>
                <p className="text-base opacity-80 mt-1">{sub}</p>
              </div>
            ))}
          </section>

          {item && (
            <section aria-label="Point en cours" className="rounded-2xl p-6" style={{ background: "#2a6040" }}>
              <p className="text-lg opacity-90">Point en cours</p>
              <p className="text-3xl font-semibold">{item.title}</p>
              <p className="text-4xl font-bold tabular-nums mt-2">
                {formatElapsed(elapsedSince(item.started_at, nowMs, offset))}
                {item.duration_min ? <span className="text-xl font-normal opacity-80"> / {item.duration_min} min</span> : null}
              </p>
            </section>
          )}

          {data.open_vote && (
            <section aria-label="Vote en cours" className="rounded-2xl p-6" style={{ background: "#f0a030", color: "#0a1f12" }}>
              <p className="text-lg font-semibold">Vote en cours — {VOTE_MODE_LABELS[data.open_vote.mode]}</p>
              <p className="text-3xl font-bold">Résolution n° {data.open_vote.numero}{data.open_vote.libelle ? ` — ${data.open_vote.libelle}` : ""}</p>
              <p className="text-xl mt-1">{data.open_vote.voices_total} voix appelées à voter</p>
              {/* Vote électronique : participation seulement, jamais le sens des votes */}
              {data.open_vote.cast !== null && data.open_vote.cast !== undefined && (
                <p className="text-2xl mt-1 font-semibold" aria-live="polite">
                  {data.open_vote.box_closed ? "Urne fermée — " : ""}{participationLine(data.open_vote.cast, data.open_vote.voices_total)}
                </p>
              )}
            </section>
          )}

          {results.length > 0 && (
            <section aria-label="Résultats">
              <h2 className="text-2xl mb-3" style={{ fontFamily: "'DM Serif Display', Georgia, serif" }}>Derniers résultats</h2>
              <ul className="space-y-3">
                {results.map((r) => (
                  <li key={r.numero} className="rounded-2xl p-5" style={{ background: "rgba(248,245,239,0.08)" }}>
                    <p className="text-2xl font-semibold">
                      Résolution n° {r.numero} : <span style={{ color: r.adopted ? "#9be7b0" : "#ffb4a8" }}>{r.adopted ? "adoptée" : "rejetée"}</span>
                    </p>
                    <p className="text-xl tabular-nums">{r.votes_for} pour · {r.votes_against} contre · {r.abstentions} abstention(s){r.blanks ? ` · ${r.blanks} blanc(s)` : ""}</p>
                    <p className="text-base opacity-80 mt-1">{r.explanation}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
