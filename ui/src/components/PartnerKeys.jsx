import React, { useCallback, useEffect, useState } from "react";
import { IxButton, IxInput } from "@siemens/ix-react";
import { api } from "../api.js";
import ErrorBox from "./ErrorBox.jsx";
import { Loading } from "./widgets.jsx";

/* Admin: API keys for external platforms (api/partner.py). A key is shown once, right after it is
   generated: the server keeps only its hash, so a lost key is revoked and replaced, not recovered. */
const num = (n) => Number(n || 0).toLocaleString();

export default function PartnerKeys() {
  const [state, setState] = useState({ loading: true });
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [fresh, setFresh] = useState(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(() => api.adminPartnerKeys()
    .then((r) => setState({ keys: r?.keys || [] }))
    .catch((e) => setState({ error: e.message })), []);
  useEffect(() => { load(); }, [load]);

  const generate = async (e) => {
    e.preventDefault();
    const value = name.trim();
    if (!value || busy) return;
    setBusy(true);
    setErr("");
    try {
      setFresh(await api.adminCreatePartnerKey(value));
      setCopied(false);
      setName("");
      await load();
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (key) => {
    setBusy(true);
    setErr("");
    try {
      await api.adminRevokePartnerKey(key.id);
      await load();
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(fresh.key);
      setCopied(true);
    } catch { /* no clipboard: the key stays on screen to copy by hand */ }
  };

  return (
    <div className="panel" aria-labelledby="partner-keys">
      <h3 id="partner-keys">Partner API keys{state.keys ? ` (${state.keys.length})` : ""}</h3>
      <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
        A key lets another platform&apos;s server ask for the startups working on a research topic (up to ten per call).
        Each key may make 100 researched calls a day; repeated topics are answered from the cache for free.
      </p>

      {err && <ErrorBox message={err} hint="nothing was changed" />}

      {fresh && (
        <div className="panel" role="status" aria-label="New API key" style={{ marginBottom: 10 }}>
          <strong>Key for {fresh.name}</strong>
          <p style={{ fontSize: 12.5, margin: "4px 0" }}>Copy it now — it will not be shown again.</p>
          <code style={{ wordBreak: "break-all" }}>{fresh.key}</code>
          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <IxButton onClick={copy}>{copied ? "Copied" : "Copy key"}</IxButton>
            <IxButton variant="secondary" onClick={() => setFresh(null)}>Done</IxButton>
          </div>
        </div>
      )}

      {state.loading && <Loading text="Loading API keys…" />}
      {state.error && <p className="muted">API keys could not be loaded: {state.error}</p>}
      {state.keys && (state.keys.length === 0
        ? <p className="muted" style={{ fontSize: 12 }}>No API keys yet. Generate one below.</p>
        : (
          <div style={{ overflowX: "auto" }}>
            <table className="dtable dense" aria-label="Partner API keys">
              <thead><tr><th>For</th><th>Key starts</th><th>Calls today</th><th>Cached today</th>
                <th>Tokens today</th><th>Tokens all time</th><th>Created</th><th /></tr></thead>
              <tbody>
                {state.keys.map((k) => (
                  <tr key={k.id} style={{ cursor: "default" }}>
                    <td><strong>{k.name}</strong>{k.revoked_at && <span className="badge" style={{ marginLeft: 6 }}>revoked</span>}</td>
                    <td><code>{k.prefix}…</code></td>
                    <td>{k.used_today} / {k.daily_limit}</td>
                    <td>{k.cached_today}</td>
                    <td>{num(k.tokens_today)}</td>
                    <td>{num(k.total?.total_tokens)}</td>
                    <td className="muted">{(k.created_at || "").slice(0, 10)}</td>
                    <td style={{ textAlign: "right" }}>
                      {!k.revoked_at && (
                        <button type="button" className="btn secondary" disabled={busy}
                          aria-label={`Revoke the API key for ${k.name}`} onClick={() => revoke(k)}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}

      <form onSubmit={generate} style={{ display: "flex", gap: 6, marginTop: 10, alignItems: "flex-end" }}>
        <div style={{ flex: 1, maxWidth: 320 }}>
          <IxInput id="partner-key-name" label="Who is the key for" placeholder="e.g. Acme Research"
            value={name} disabled={busy} onValueChange={(e) => setName(e.detail ?? e.target?.value ?? "")} />
        </div>
        <IxButton type="submit" disabled={busy || name.trim().length < 2}>
          {busy ? "Working…" : "Generate key"}
        </IxButton>
      </form>
    </div>
  );
}
