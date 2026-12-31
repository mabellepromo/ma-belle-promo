// Onglet « Restituer » (lot 5) : compte rendu aux membres (page personnelle,
// e-mail, WhatsApp), version publique (brouillon d'article après validation
// admin), diaporama imprimable, mises à jour proposées (jamais automatiques),
// formalités, archive ZIP complète et désactivation des liens à J+30.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
  Archive, FilePlus2, Globe, Loader2, Mail, MessageCircle, Plus, Presentation, RefreshCw, Send, ShieldOff,
} from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { openDoc } from "../../../lib/documentGenerators";
import { buildWhatsAppUrl } from "../../../lib/proxy";
import { inp } from "../shared.jsx";
import {
  CATEGORY_LABELS, DOC_KIND_LABELS, TO_COMPLETE, addDays, assemblySubtitle, countToComplete, formatDay,
  formatShortDay, markdownToHtml, printShell, todayLome,
} from "../../../lib/assembly";
import { buildSendProofCsv, buildWhatsAppMessage, dateTimeShort } from "../../../lib/assemblyConvene";
import {
  attendanceOf, buildMembersReportDraft, buildPublicReportDraft, buildRestitutionSlidesHtml, finalVote,
} from "../../../lib/assemblyReports";
import { createZip, safeFileName } from "../../../lib/zipStore";
import { Btn, LabeledField, Modal, Panel, callRpc, must } from "./ui.jsx";
import { DocStatus, DocumentEditor } from "./DocumentsPanel.jsx";
import {
  FORMALITY_SORT, createReportDocument, downloadBlob, fetchReportInputs, sessionFinished, useReportData,
} from "./reportData.js";

const TASK_STATUS = { todo: "À faire", doing: "En cours", done: "Fait" };

// Pistes proposées à Eric : rien n'est affirmé obligatoire
const FORMALITY_IDEAS = [
  "Autorités : vérifier si une déclaration de modification est requise",
  "Banque : vérifier si les signataires du compte doivent changer",
  "Assurance : vérifier si le contrat doit être mis à jour",
];

async function callMail(body) {
  const { data, error } = await supabase.functions.invoke("assembly-mail", { body });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* réponse non JSON */ }
    throw new Error(msg);
  }
  return data;
}

function csvLine(cells) {
  return cells.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";");
}

export default function RestorePanel({ assembly, meta, rules, tasks, proxySettings, isAdmin, onChanged }) {
  const { data, error, reload } = useReportData(assembly.id);
  const [openId, setOpenId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [conv, setConv] = useState(null);          // liste des membres et de leurs liens
  const [selected, setSelected] = useState(new Set());
  const [confirm, setConfirm] = useState(null);    // "send" | "revoke"
  const [wa, setWa] = useState(null);
  const [formality, setFormality] = useState({ title: "", owner: "", due: addDays(assembly.date, 30) });

  const loadConv = useCallback(async () => {
    if (!isAdmin) return;
    try {
      setConv(await callRpc("assembly_admin_convocation", { p_assembly_id: assembly.id }));
    } catch (e) { toast.error(e.message); }
  }, [assembly.id, isAdmin]);
  useEffect(() => { loadConv(); }, [loadConv]);

  const builders = useMemo(() => ({
    members_report: async () => buildMembersReportDraft({ assembly, ...(await fetchReportInputs(assembly.id)) }),
    public_report: async () => buildPublicReportDraft({ assembly, ...(await fetchReportInputs(assembly.id)) }),
  }), [assembly]);

  // Compte rendu déjà envoyé (e-mail accepté ou WhatsApp déclaré), par nom
  const reportSent = useMemo(() => {
    const map = new Map();
    for (const r of data?.proof?.rows || []) {
      if (r.kind === "report" && r.result !== "failed") map.set(r.member_name, r);
    }
    return map;
  }, [data]);

  const members = useMemo(() => conv?.members || [], [conv]);
  useEffect(() => {
    setSelected(new Set(members.filter((m) => m.invitation_id && !m.link_revoked && m.has_email && !reportSent.has(m.name))
      .map((m) => m.member_id)));
  }, [members, reportSent]);

  if (error) return <Panel title="Restituer"><p className="text-sm text-red-700" role="alert">{error}</p></Panel>;
  if (!data) {
    return <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Chargement…</div>;
  }

  const finished = sessionFinished(data.state);
  const docOf = (kind) => data.docs.find((d) => d.kind === kind) || null;
  const report = docOf("members_report");
  const publicDoc = docOf("public_report");
  const reportReady = report && ["validated", "signed"].includes(report.status);
  const isTest = meta.is_test || proxySettings?.is_test;
  const revokeFrom = addDays(assembly.date, 30);
  const formalities = tasks.filter((t) => !t.resolution_id && t.sort >= FORMALITY_SORT);
  const adopted = (data.state?.resolutions || []).filter((r) => finalVote(r)?.adopted);
  const elections = adopted.filter((r) => r.category === "election");
  const statutes = adopted.filter((r) => r.category === "statutes");

  async function run(action, success) {
    setBusy(true);
    try {
      const out = await action();
      if (success) toast.success(typeof success === "function" ? success(out) : success);
      await reload();
      await loadConv();
      return out;
    } catch (e) {
      toast.error(e.message);
      return null;
    } finally { setBusy(false); }
  }

  async function create(kind) {
    await run(async () => {
      const draft = await builders[kind]();
      const doc = await createReportDocument(assembly.id, kind, DOC_KIND_LABELS[kind], draft);
      setOpenId(doc.id);
    }, "Brouillon créé depuis la séance");
  }

  const toggleShare = () => run(() => callRpc("assembly_admin_share_document", {
    p_document_id: report.id, p_shared: !report.shared_with_members,
  }), report.shared_with_members ? "Compte rendu retiré de la page des membres" : "Compte rendu publié sur la page des membres");

  const sendTest = () => run(() => callMail({ mode: "test", assembly_id: assembly.id, kind: "report" }),
    (out) => `E-mail de test envoyé à ${out.to}`);

  async function sendEmails() {
    setConfirm(null);
    await run(() => callMail({ mode: "send", assembly_id: assembly.id, kind: "report", member_ids: [...selected] }),
      (out) => `${out.sent} e-mail(s) envoyé(s)${out.failed ? `, ${out.failed} échec(s)` : ""}`);
  }

  async function openWhatsApp(m) {
    try {
      const { token, first_name: firstName } = await callRpc("proxy_admin_get_link", {
        p_invitation_id: m.invitation_id, p_purpose: "whatsapp",
      });
      setWa({ member: m, text: buildWhatsAppMessage("report", { firstName, type: assembly.type, startsAt: proxySettings.starts_at, token }) });
    } catch (e) { toast.error(e.message); }
  }

  async function declareWhatsApp() {
    const m = wa.member;
    setWa(null);
    await run(() => callRpc("assembly_admin_declare_whatsapp", {
      p_assembly_id: assembly.id, p_member_id: m.member_id, p_kind: "report",
    }), (out) => `Envoi WhatsApp à ${m.name} déclaré par ${out.declared_by}`);
  }

  async function createArticle() {
    await run(async () => {
      const { data: v } = await supabase.from("assembly_document_versions").select("content")
        .eq("document_id", publicDoc.id).eq("version", publicDoc.current_version).single();
      return callRpc("assembly_admin_create_public_article", { p_document_id: publicDoc.id, p_html: markdownToHtml(v.content) });
    }, "Article créé en BROUILLON : relis-le et publie-le depuis le module Articles.");
  }

  function printSlides() {
    openDoc(buildRestitutionSlidesHtml({ assembly, state: data.state, decisions: data.decisions }), "diaporama-restitution.html");
  }

  async function addFormality(title) {
    const t = (title ?? formality.title).trim();
    if (t.length < 3) { toast.error("Indique un intitulé (3 caractères minimum)."); return; }
    await run(async () => {
      await must(supabase.from("assembly_tasks").insert({
        assembly_id: assembly.id, title: t, owner: formality.owner.trim() || null, due_date: formality.due || revokeFrom,
        manual_due: true, status: "todo", sort: FORMALITY_SORT + formalities.length,
      }));
      setFormality({ ...formality, title: "", owner: "" });
      onChanged?.();
    }, "Ajouté aux formalités");
  }

  async function patchTask(id, values) {
    await run(async () => {
      await must(supabase.from("assembly_tasks").update(values).eq("id", id));
      onChanged?.();
    });
  }

  async function revokeLinks() {
    setConfirm(null);
    await run(async () => {
      const out = await callRpc("assembly_admin_revoke_links", { p_assembly_id: assembly.id });
      if (out?.ok === false) throw new Error(`Trop tôt : possible à partir du ${formatDay(revokeFrom)} (J+30).`);
      return out;
    }, (out) => `${out.revoked} lien(s) personnel(s) désactivé(s)`);
  }

  // Archive complète : documents (toutes les versions), signatures, preuve
  // de convocation, présences, résultats, registre, journal.
  async function exportArchive() {
    await run(async () => {
      const [allDocs, versions, journal] = await Promise.all([
        must(supabase.from("assembly_documents").select("*").eq("assembly_id", assembly.id).order("created_at")),
        must(supabase.from("assembly_document_versions").select("document_id, version, content, sources, note, created_at, created_by_email")
          .in("document_id", (await must(supabase.from("assembly_documents").select("id").eq("assembly_id", assembly.id))).map((d) => d.id))
          .order("version")),
        must(supabase.from("assembly_audit_log").select("created_at, action, actor_email, detail").eq("assembly_id", assembly.id)
          .order("created_at")),
      ]);
      const sigs = data.minutes ? data.signatures : [];
      const files = [];
      const subtitle = assemblySubtitle(assembly);
      for (const d of allDocs) {
        const base = `documents/${safeFileName(d.title)}`;
        const vs = versions.filter((v) => v.document_id === d.id);
        for (const v of vs) files.push({ name: `${base}/v${v.version}.md`, data: v.content });
        const last = vs[vs.length - 1];
        if (last) files.push({ name: `${base}/${safeFileName(d.title)}-v${last.version}-${d.status}.html`, data: printShell(d.title, subtitle, markdownToHtml(last.content)) });
        if (vs.some((v) => (v.sources || []).length)) {
          files.push({ name: `${base}/sources.csv`, data: [csvLine(["Version", "Donnée", "Valeur", "Source", "Extrait le"]),
            ...vs.flatMap((v) => (v.sources || []).map((s) => csvLine([v.version, s.label, s.value, s.source, s.extracted_at])))].join("\r\n") });
        }
      }
      files.push({ name: "signatures-pv.csv", data: [csvLine(["Version", "Signataire", "Qualité", "Signé le", "Enregistré le", "Par"]),
        ...sigs.map((s) => csvLine([s.version, s.signer_name, s.signer_title, s.signed_on, s.recorded_at, s.recorded_by_email]))].join("\r\n") });
      files.push({ name: "preuve-convocation.csv", data: buildSendProofCsv(data.proof) });
      const att = attendanceOf(data.state);
      files.push({ name: "presences.csv", data: [csvLine(["Membre", "Situation", "Détail"]),
        ...att.present.map((m) => csvLine([m.name, "présent", m.mode || `parti à ${m.last_departed_at || ""}`])),
        ...att.represented.map((m) => csvLine([m.name, "représenté", m.gave_proxy_to])),
        ...att.absent.map((m) => csvLine([m.name, "absent", ""]))].join("\r\n") });
      files.push({ name: "resultats-votes.csv", data: [csvLine(["N°", "Résolution", "Catégorie", "Mode", "Pour", "Contre", "Abstentions", "Blancs", "Résultat"]),
        ...(data.state?.resolutions || []).map((r) => {
          const v = finalVote(r);
          return csvLine([r.numero, r.libelle, CATEGORY_LABELS[r.category] || r.category, v?.mode, v?.votes_for, v?.votes_against,
            v?.abstentions, v?.blanks, v ? (v.adopted ? "adoptée" : "rejetée") : "non votée"]);
        })].join("\r\n") });
      files.push({ name: "registre-des-decisions.csv", data: [csvLine(["Décision", "Responsable", "Échéance", "État"]),
        ...data.decisions.map((t) => csvLine([t.title, t.owner, t.due_date, TASK_STATUS[t.status]]))].join("\r\n") });
      files.push({ name: "formalites.csv", data: [csvLine(["Formalité", "Responsable", "Échéance", "État"]),
        ...formalities.map((t) => csvLine([t.title, t.owner, t.due_date, TASK_STATUS[t.status]]))].join("\r\n") });
      files.push({ name: "journal.csv", data: [csvLine(["Date", "Action", "Par", "Détail"]),
        ...journal.map((j) => csvLine([j.created_at, j.action, j.actor_email, JSON.stringify(j.detail)]))].join("\r\n") });
      files.push({ name: "LISEZMOI.txt", data: [
        `Archive de l'${subtitle}`,
        `Générée le ${formatDay(todayLome())} depuis le tableau de bord MBP.`,
        "Contenu : documents (toutes les versions, en Markdown, et la dernière en HTML imprimable),",
        "signatures du PV, preuve de convocation, présences, résultats des votes, registre des décisions,",
        "formalités et journal. Aucun lien personnel ni aucun vote secret n'y figure.",
      ].join("\r\n") });
      downloadBlob(new Blob([createZip(files)], { type: "application/zip" }), `archive-${safeFileName(assembly.titre)}-${assembly.date}.zip`);
      await callRpc("assembly_admin_log_archive", { p_assembly_id: assembly.id, p_files: files.length });
      return files.length;
    }, (n) => `Archive téléchargée (${n} fichiers)`);
  }

  const docRow = (doc) => (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm"><strong>{doc.title}</strong> · v{doc.current_version} · <DocStatus status={doc.status} />
        {doc.shared_with_members && ["validated", "signed"].includes(doc.status) && <span className="text-xs text-emerald-700"> · visible par les membres</span>}
      </span>
      <Btn small onClick={() => setOpenId(doc.id)}>Ouvrir</Btn>
    </div>
  );

  if (!finished) {
    return (
      <Panel title="Restituer">
        <p className="text-sm text-muted-foreground">Disponible une fois la séance close (onglet « Tenir »).</p>
      </Panel>
    );
  }

  const waUrl = wa ? buildWhatsAppUrl(wa.member.phone, wa.text) : null;

  return (
    <div className="space-y-4">
      <Panel title="Compte rendu aux membres"
        subtitle="Une page claire : les décisions, les résultats et les prochaines étapes. Publiée sur la page personnelle de chacun, annoncée par e-mail ou WhatsApp."
        actions={<Btn small icon={RefreshCw} onClick={() => { reload(); loadConv(); }} disabled={busy}>Actualiser</Btn>}>
        {!report
          ? <Btn icon={FilePlus2} tone="primary" onClick={() => create("members_report")} disabled={busy}>Générer le compte rendu</Btn>
          : docRow(report)}
        {data.decisions.length === 0 && (
          <p className="text-xs text-amber-700 mt-2">Les prochaines étapes viennent du registre des décisions (onglet « Rédiger ») : crée-le d'abord.</p>
        )}

        {isAdmin && report && (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap gap-2">
              <Btn icon={Globe} onClick={toggleShare} disabled={busy || (!report.shared_with_members && !reportReady)}
                title={!reportReady ? "Le compte rendu doit d'abord être validé" : undefined}>
                {report.shared_with_members ? "Retirer de la page des membres" : "Publier sur la page des membres"}
              </Btn>
              <Btn icon={Mail} onClick={sendTest} disabled={busy}>E-mail de test (à mon compte)</Btn>
              <Btn icon={Send} tone="primary" onClick={() => setConfirm("send")}
                disabled={busy || isTest || !report.shared_with_members || !reportReady || selected.size === 0}
                title={isTest ? "Assemblée de test : seuls les e-mails de test sont permis" : !report.shared_with_members ? "Publie d'abord le compte rendu" : undefined}>
                Envoyer par e-mail ({selected.size})
              </Btn>
            </div>
            {members.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground border-b border-border">
                      <th className="py-2 pr-2"><span className="sr-only">Choisir</span></th>
                      <th className="py-2 pr-2">Membre</th><th className="py-2 pr-2">Compte rendu</th><th className="py-2"><span className="sr-only">WhatsApp</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {members.map((m) => {
                      const usable = m.invitation_id && !m.link_revoked;
                      const sent = reportSent.get(m.name);
                      return (
                        <tr key={m.member_id} className="border-b border-border/60">
                          <td className="py-2 pr-2">
                            <input type="checkbox" aria-label={`Choisir ${m.name}`} disabled={!usable || !m.has_email}
                              checked={selected.has(m.member_id)}
                              onChange={(e) => setSelected((s) => {
                                const next = new Set(s);
                                if (e.target.checked) next.add(m.member_id); else next.delete(m.member_id);
                                return next;
                              })} />
                          </td>
                          <td className="py-2 pr-2">{m.name}
                            {!usable && <span className="block text-[11px] text-red-700">lien inactif</span>}
                            {!m.has_email && <span className="block text-[11px] text-muted-foreground">pas d'e-mail</span>}
                          </td>
                          <td className="py-2 pr-2">{sent
                            ? <span>{sent.channel === "email" ? "E-mail" : "WhatsApp (déclaré)"}<span className="block text-[11px] text-muted-foreground">{dateTimeShort(sent.at)}</span></span>
                            : <span className="text-muted-foreground">—</span>}</td>
                          <td className="py-2">
                            <Btn small icon={MessageCircle} onClick={() => openWhatsApp(m)}
                              disabled={busy || !usable || !m.has_phone || !report.shared_with_members || isTest || !proxySettings}>
                              WhatsApp
                            </Btn>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Panel>

      <Panel title="Version publique (site)"
        subtitle="Facultative. Aucune donnée personnelle : ni nom, ni liste de présence. Devient un article en brouillon, après validation par un admin.">
        {!publicDoc
          ? <Btn icon={FilePlus2} onClick={() => create("public_report")} disabled={busy}>Générer la version publique</Btn>
          : docRow(publicDoc)}
        <p className="text-xs text-amber-700 mt-2">
          Avant de valider : vérifie qu'aucun nom ni aucune donnée personnelle n'apparaît (les intitulés des élections et exclusions sont déjà remplacés par leur catégorie).
        </p>
        {isAdmin && publicDoc?.status === "validated" && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Btn icon={Globe} onClick={createArticle} disabled={busy}>Créer le brouillon d'article</Btn>
            <Link to="/dashboard/articles" className="text-sm underline text-primary">Ouvrir le module Articles</Link>
          </div>
        )}
      </Panel>

      <Panel title="Diaporama de restitution" subtitle="Imprimable (A4 paysage) : chiffres clés, décisions, prochaines étapes.">
        <Btn icon={Presentation} onClick={printSlides}>Ouvrir le diaporama</Btn>
      </Panel>

      <Panel title="Mises à jour proposées" subtitle="Jamais automatiques : c'est toi qui les fais, dans le module concerné.">
        {elections.length === 0 && statutes.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucune mise à jour proposée (pas d'élection ni de modification des statuts adoptée).</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {elections.map((r) => (
              <li key={r.id}>Résolution n° {r.numero} (élection) adoptée : mettre à jour les mandats.{" "}
                <Link to="/dashboard/mandats" className="underline text-primary">Ouvrir Mandats</Link>
                {isAdmin && <> · <button type="button" className="underline text-primary" onClick={() => addFormality(`Mettre à jour les mandats (résolution n° ${r.numero})`)}>ajouter aux formalités</button></>}
              </li>
            ))}
            {statutes.map((r) => (
              <li key={r.id}>Résolution n° {r.numero} (statuts) adoptée : déposer la nouvelle version des statuts.{" "}
                <Link to="/dashboard/documents" className="underline text-primary">Ouvrir Documents</Link>
                {isAdmin && <> · <button type="button" className="underline text-primary" onClick={() => addFormality(`Déposer la nouvelle version des statuts (résolution n° ${r.numero})`)}>ajouter aux formalités</button></>}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Formalités" subtitle="Liste tenue par toi : autorités, banque, assurance…">
        <p className="text-sm rounded-xl border border-amber-300 bg-amber-50 text-amber-900 p-3 mb-3" role="note">
          Le site n'affirme aucune obligation légale. Chaque formalité est à vérifier auprès de la source compétente
          (statuts, administration, banque, assureur) avant d'être considérée comme requise.
        </p>
        <div className="flex flex-wrap items-end gap-2 mb-2">
          <LabeledField label="Formalité">
            <input className={`${inp} w-72`} value={formality.title} onChange={(e) => setFormality({ ...formality, title: e.target.value })} />
          </LabeledField>
          <LabeledField label="Responsable">
            <input className={`${inp} w-40`} value={formality.owner} onChange={(e) => setFormality({ ...formality, owner: e.target.value })} />
          </LabeledField>
          <LabeledField label="Échéance">
            <input type="date" className={`${inp} w-36`} value={formality.due} onChange={(e) => setFormality({ ...formality, due: e.target.value })} />
          </LabeledField>
          <Btn icon={Plus} onClick={() => addFormality()} disabled={busy}>Ajouter</Btn>
        </div>
        <p className="text-xs text-muted-foreground mb-3">
          Pistes à vérifier :{" "}
          {FORMALITY_IDEAS.map((idea, i) => (
            <button key={i} type="button" className="underline text-primary mr-2" onClick={() => setFormality({ ...formality, title: idea })}>{idea.split(" :")[0]}</button>
          ))}
        </p>
        {formalities.length === 0 ? <p className="text-sm text-muted-foreground">Aucune formalité.</p> : (
          <ul className="divide-y divide-border">
            {formalities.map((t) => (
              <li key={t.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                <span>{t.title}<span className="block text-[11px] text-muted-foreground">{t.owner || TO_COMPLETE} · {formatShortDay(t.due_date)}</span></span>
                <select className={`${inp} w-28`} value={t.status} aria-label={`État — ${t.title}`}
                  onChange={(e) => patchTask(t.id, { status: e.target.value, done_at: e.target.value === "done" ? new Date().toISOString() : null })}>
                  {Object.entries(TASK_STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {isAdmin && (
        <Panel title="Archive complète (ZIP)"
          subtitle="Tous les documents et leurs versions, signatures, preuve de convocation, présences, résultats, registre, formalités et journal. Sans lien personnel ni vote secret.">
          <Btn icon={Archive} onClick={exportArchive} disabled={busy}>Télécharger l'archive</Btn>
        </Panel>
      )}

      {isAdmin && (
        <Panel title="Liens personnels (J+30)"
          subtitle={`Les liens de cette assemblée (page personnelle et procuration) se désactivent à partir du ${formatDay(revokeFrom)}. La page affiche alors « lien non valide ».`}>
          <Btn icon={ShieldOff} onClick={() => setConfirm("revoke")} disabled={busy || (!isTest && todayLome() < revokeFrom)}
            title={!isTest && todayLome() < revokeFrom ? `Possible à partir du ${formatDay(revokeFrom)}` : undefined}>
            Désactiver les liens personnels
          </Btn>
        </Panel>
      )}

      {openId && (
        <DocumentEditor documentId={openId} assembly={assembly} meta={meta} rules={rules} tasks={[]} isAdmin={isAdmin}
          buildDraft={builders[(data.docs.find((d) => d.id === openId) || {}).kind]}
          onClose={() => { setOpenId(null); reload(); }} />
      )}

      {confirm === "send" && (
        <Modal title="Compte rendu par e-mail" onClose={() => setConfirm(null)}>
          <p className="text-sm">{selected.size} membre(s) vont recevoir un e-mail qui renvoie à leur page personnelle, où le compte rendu est publié.</p>
          <p className="text-sm text-muted-foreground mt-2">Les envois réels restent bloqués par le serveur tant que le Bureau ne les a pas autorisés.</p>
          <div className="flex justify-end gap-2 mt-4">
            <Btn onClick={() => setConfirm(null)}>Annuler</Btn>
            <Btn tone="primary" icon={Send} onClick={sendEmails} disabled={busy}>Envoyer</Btn>
          </div>
        </Modal>
      )}
      {confirm === "revoke" && (
        <Modal title="Désactiver les liens personnels" onClose={() => setConfirm(null)}>
          <p className="text-sm">
            Tous les liens de cette assemblée cessent de fonctionner : la page personnelle, la procuration et le compte rendu en ligne.
            C'est définitif. Garde l'archive ZIP avant.
          </p>
          <div className="flex justify-end gap-2 mt-4">
            <Btn onClick={() => setConfirm(null)}>Annuler</Btn>
            <Btn tone="primary" icon={ShieldOff} onClick={revokeLinks} disabled={busy}>Désactiver</Btn>
          </div>
        </Modal>
      )}
      {wa && (
        <Modal title={`Compte rendu par WhatsApp — ${wa.member.name}`} onClose={() => setWa(null)}>
          <pre className="text-sm whitespace-pre-wrap bg-muted rounded-lg p-3 max-h-72 overflow-y-auto">{wa.text}</pre>
          {countToComplete(wa.text) > 0 && <p className="text-xs text-amber-700 mt-1">Le message contient « {TO_COMPLETE} ».</p>}
          <div className="flex flex-wrap justify-end gap-2 mt-4">
            {waUrl && <a href={waUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-border text-sm">Ouvrir WhatsApp</a>}
            <Btn tone="primary" onClick={declareWhatsApp} disabled={busy}>J'ai envoyé le message</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}
