'use client';

import { useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Copy, History, KeyRound, Loader2, Plug, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { MCP_SCOPES, type McpScope } from '@/lib/mcp/scopes';

export interface McpTokenSummary {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: McpScope[];
  createdAt: string;
  lastUsedAt: string | null;
}

// Message keys of each scope under settings.mcp.scopes (a key cannot hold ':').
// A reserved scope has no entry until it can be granted; it is then neither
// offered nor listed.
const SCOPE_MESSAGE_KEYS = {
  'programs:write': 'programsWrite',
  'equipment:write': 'equipmentWrite',
  'profile:write': 'profileWrite',
  'sessions:write': 'sessionsWrite',
  'sessions:edit': 'sessionsEdit',
} as const satisfies Partial<Record<McpScope, string>>;

type LabelledScope = keyof typeof SCOPE_MESSAGE_KEYS;

function isLabelled(scope: McpScope): scope is LabelledScope {
  return scope in SCOPE_MESSAGE_KEYS;
}

interface Props {
  // Scopes the token API accepts today (GYMCOACH_MCP_GRANTABLE_SCOPES), passed
  // in by the server page: only these get a switch.
  grantableScopes: readonly McpScope[];
  initialTokens: McpTokenSummary[];
}

export function McpSection({ grantableScopes, initialTokens }: Props) {
  const t = useTranslations('settings.mcp');
  const format = useFormatter();
  const [tokens, setTokens] = useState(initialTokens);
  const [name, setName] = useState('ChatGPT');
  // Least privilege: new connections start read-only; the user opts in to each
  // write scope separately.
  const [scopes, setScopes] = useState<McpScope[]>([]);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [connectorUrl, setConnectorUrl] = useState<string | null>(null);

  function scopeNames(tokenScopes: readonly McpScope[]): string[] {
    return tokenScopes
      .filter(isLabelled)
      .map((scope) => t(`scopes.${SCOPE_MESSAGE_KEYS[scope]}.name`));
  }

  function toggleScope(scope: McpScope, enabled: boolean) {
    setScopes((current) =>
      MCP_SCOPES.filter((candidate) =>
        candidate === scope ? enabled : current.includes(candidate),
      ),
    );
  }

  async function createToken() {
    setCreating(true);
    try {
      const res = await fetch('/api/mcp-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, scopes }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        token?: McpTokenSummary;
        connectorUrl?: string;
      };
      if (!res.ok || !body.token || !body.connectorUrl) {
        throw new Error(body.error ?? t('createError'));
      }
      setTokens((current) => [body.token!, ...current]);
      setConnectorUrl(body.connectorUrl);
      toast.success(t('created'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('createError'));
    } finally {
      setCreating(false);
    }
  }

  async function revokeToken(id: string) {
    setRevokingId(id);
    try {
      const res = await fetch(`/api/mcp-tokens/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(t('revokeError'));
      setTokens((current) => current.filter((token) => token.id !== id));
      toast.success(t('revoked'));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('revokeError'));
    } finally {
      setRevokingId(null);
    }
  }

  async function copyConnectorUrl() {
    if (!connectorUrl) return;
    await navigator.clipboard.writeText(connectorUrl);
    toast.success(t('copied'));
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Plug className="size-4" />
          {t('title')}
        </h2>
        <p className="text-xs text-muted-foreground">{t('description')}</p>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <label className="grid gap-1.5">
            <span className="text-sm font-medium">{t('keyName')}</span>
            <Input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
          </label>
          <Button onClick={createToken} disabled={creating || name.trim().length === 0}>
            {creating ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <KeyRound className="size-4" />
            )}
            <span className="ml-2">{t('create')}</span>
          </Button>
        </div>

        <fieldset className="grid gap-2 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">{t('permissions')}</legend>
          <p className="text-xs text-muted-foreground">{t('permissionsDescription')}</p>
          {grantableScopes.filter(isLabelled).map((scope) => {
            const key = SCOPE_MESSAGE_KEYS[scope];
            return (
              <label key={scope} className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">{t(`scopes.${key}.name`)}</p>
                  <p className="text-xs text-muted-foreground">{t(`scopes.${key}.description`)}</p>
                </div>
                <Switch
                  checked={scopes.includes(scope)}
                  onCheckedChange={(enabled) => toggleScope(scope, enabled)}
                  aria-label={t(`scopes.${key}.name`)}
                />
              </label>
            );
          })}
        </fieldset>

        {connectorUrl && (
          <div className="rounded-md border border-emerald-500/40 bg-emerald-500/5 p-3">
            <p className="text-sm font-medium">{t('readyTitle')}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t('readyDescription')}</p>
            <div className="mt-3 flex gap-2">
              <Input value={connectorUrl} readOnly className="min-w-0 font-mono text-xs" />
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={copyConnectorUrl}
                title={t('copy')}
              >
                <Copy className="size-4" />
              </Button>
            </div>
          </div>
        )}

        <div className="grid gap-2">
          <p className="text-sm font-medium">{t('activeKeys')}</p>
          {tokens.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noKeys')}</p>
          ) : (
            tokens.map((token) => (
              <div key={token.id} className="grid gap-2 rounded-md border p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{token.name}</p>
                    <p className="font-mono text-xs text-muted-foreground">{token.tokenPrefix}</p>
                    <p className="text-xs text-muted-foreground">
                      {scopeNames(token.scopes).length > 0
                        ? t('grants', {
                            scopes: format.list(scopeNames(token.scopes), {
                              type: 'conjunction',
                              style: 'narrow',
                            }),
                          })
                        : t('readOnly')}
                      {token.lastUsedAt
                        ? ` · ${t('lastUsed', {
                            date: format.dateTime(new Date(token.lastUsedAt), {
                              day: '2-digit',
                              month: '2-digit',
                              year: 'numeric',
                            }),
                          })}`
                        : ''}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => revokeToken(token.id)}
                    disabled={revokingId === token.id}
                    title={t('revoke')}
                  >
                    {revokingId === token.id ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Trash2 className="size-4" />
                    )}
                  </Button>
                </div>
                <McpTokenActivity tokenId={token.id} />
              </div>
            ))
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// One row of GET /api/mcp-tokens/[id]/audit.
export interface McpAuditEntry {
  id: string;
  createdAt: string;
  tool: string;
  outcome: 'ok' | 'refused' | 'error';
  errorCode: string | null;
}

const OUTCOME_BADGES = {
  ok: 'secondary',
  refused: 'outline',
  error: 'destructive',
} as const;

// The recent write calls of one connection (issue #331), loaded on demand so
// the settings page does not read the audit log of every connection.
function McpTokenActivity({ tokenId }: { tokenId: string }) {
  const t = useTranslations('settings.mcp.activity');
  const format = useFormatter();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<
    | { kind: 'idle' }
    | { kind: 'loading' }
    | { kind: 'error' }
    | { kind: 'loaded'; entries: McpAuditEntry[] }
  >({ kind: 'idle' });

  // Number of the latest load. Hiding and showing again quickly starts a new
  // load while an older one is still pending; only the latest may set the
  // state, so a slow earlier answer never replaces a newer one (issue #623).
  const loadId = useRef(0);

  async function toggle() {
    const next = !open;
    setOpen(next);
    const id = ++loadId.current;
    if (!next) return;
    setState({ kind: 'loading' });
    try {
      const res = await fetch(`/api/mcp-tokens/${encodeURIComponent(tokenId)}/audit`);
      if (!res.ok) throw new Error('audit');
      const body = (await res.json()) as { entries?: McpAuditEntry[] };
      if (id === loadId.current) setState({ kind: 'loaded', entries: body.entries ?? [] });
    } catch {
      if (id === loadId.current) setState({ kind: 'error' });
    }
  }

  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="justify-start px-0 text-xs"
        onClick={toggle}
        aria-expanded={open}
      >
        <History className="size-3.5" />
        <span className="ml-1.5">{open ? t('hide') : t('show')}</span>
      </Button>
      {open && (
        <div className="grid gap-1" aria-label={t('title')} role="region">
          {state.kind === 'loading' && (
            <p className="text-xs text-muted-foreground">{t('loading')}</p>
          )}
          {state.kind === 'error' && <p className="text-xs text-destructive">{t('error')}</p>}
          {state.kind === 'loaded' && state.entries.length === 0 && (
            <p className="text-xs text-muted-foreground">{t('empty')}</p>
          )}
          {state.kind === 'loaded' && state.entries.length > 0 && (
            <ul className="grid gap-1">
              {state.entries.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-muted-foreground">
                    {format.dateTime(new Date(entry.createdAt), {
                      day: '2-digit',
                      month: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                  <span className="font-mono">{entry.tool}</span>
                  <Badge variant={OUTCOME_BADGES[entry.outcome]}>
                    {t(`outcome.${entry.outcome}`)}
                  </Badge>
                  {entry.errorCode && (
                    <span className="font-mono text-muted-foreground">{entry.errorCode}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
