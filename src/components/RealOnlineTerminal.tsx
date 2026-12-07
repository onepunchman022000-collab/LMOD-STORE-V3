import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Crown,
  Database,
  Radio,
  RefreshCw,
  Shield,
  Terminal,
  Wifi,
  X,
} from 'lucide-react';
import type { TerminalStatusResponse } from '../types/mod';
import { fetchTerminalStatus } from '../services/api';
import { getFlagEmoji, timeAgo } from '../utils/modUtils';

interface RealOnlineTerminalProps {
  mode?: 'embedded' | 'modal';
  open?: boolean;
  onClose?: () => void;
  onOpenAdmin?: () => void;
  onOpenOwner?: () => void;
  titleLabel?: string;
}

interface CliLine {
  id: number;
  kind: 'cmd' | 'out' | 'warn';
  text: string;
}

function formatUptime(sec: number): string {
  if (!sec || sec < 60) return `${sec || 0}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return `${m}m ${s}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function RealOnlineTerminal({
  mode = 'embedded',
  open = true,
  onClose,
  onOpenAdmin,
  onOpenOwner,
  titleLabel = 'DARKRED // REAL ONLINE TERMINAL',
}: RealOnlineTerminalProps) {
  const [data, setData] = useState<TerminalStatusResponse | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [commandInput, setCommandInput] = useState('');
  const [cliLines, setCliLines] = useState<CliLine[]>([
    {
      id: 1,
      kind: 'out',
      text: 'DARKRED TERMINAL v2.0 ONLINE // Type "help" for commands (status, online, logs, admin, owner, clear)',
    },
  ]);
  const outputEndRef = useRef<HTMLDivElement | null>(null);

  const isVisible = mode === 'embedded' || open;

  async function refreshTerminal(showSpinner = false) {
    if (showSpinner) setRefreshing(true);
    try {
      const next = await fetchTerminalStatus();
      setData(next);
    } catch {
      // ignore transient network error
    } finally {
      if (showSpinner) setRefreshing(false);
    }
  }

  useEffect(() => {
    if (!isVisible) return;
    void refreshTerminal();
    const timer = window.setInterval(() => {
      void refreshTerminal();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [isVisible]);

  useEffect(() => {
    outputEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [cliLines]);

  if (!isVisible) return null;

  function appendLines(lines: Array<{ kind: CliLine['kind']; text: string }>) {
    setCliLines((prev) => [
      ...prev.slice(-60),
      ...lines.map((l, idx) => ({
        id: Date.now() + idx + Math.random(),
        kind: l.kind,
        text: l.text,
      })),
    ]);
  }

  function handleRunCommand(e: React.FormEvent) {
    e.preventDefault();
    const raw = commandInput.trim();
    if (!raw) return;
    setCommandInput('');

    const cmd = raw.toLowerCase();
    appendLines([{ kind: 'cmd', text: `root@darkgpt:~$ ${raw}` }]);

    if (cmd === 'clear' || cmd === 'cls') {
      setCliLines([]);
      return;
    }

    if (cmd === 'help' || cmd === '/help') {
      appendLines([
        {
          kind: 'out',
          text: 'COMMANDS: status | online | logs | admin | owner | refresh | clear',
        },
      ]);
      return;
    }

    if (cmd === 'refresh') {
      void refreshTerminal(true);
      appendLines([{ kind: 'out', text: 'Synced live telemetry from server.' }]);
      return;
    }

    if (cmd === 'status' || cmd === 'stats') {
      if (!data) {
        appendLines([{ kind: 'warn', text: 'Telemetry still syncing...' }]);
        return;
      }
      appendLines([
        {
          kind: 'out',
          text: `ONLINE=${data.onlineCount}/${data.totalDevices} | DB=${data.dbBackend.toUpperCase()} | UPTIME=${formatUptime(data.uptimeSec)}`,
        },
        {
          kind: 'out',
          text: `VISITS=${data.visits} | DOWNLOADS=${data.downloads} | MODS=${data.modsCount} | LOVES=${data.loves} | RATINGS=${data.ratings}`,
        },
      ]);
      return;
    }

    if (cmd === 'online' || cmd === 'users') {
      const list = data?.onlineDevices || [];
      if (list.length === 0) {
        appendLines([{ kind: 'warn', text: '0 active devices online right now.' }]);
        return;
      }
      appendLines(
        list.slice(0, 10).map((d) => ({
          kind: 'out' as const,
          text: `● ${d.name} [${d.country}] ${d.device} (${d.version}) — ${timeAgo(d.lastSeen)}`,
        }))
      );
      return;
    }

    if (cmd === 'logs') {
      const logs = data?.logs || [];
      if (logs.length === 0) {
        appendLines([{ kind: 'warn', text: 'Event stream is empty.' }]);
        return;
      }
      appendLines(
        logs.slice(0, 8).map((l) => ({
          kind: 'out' as const,
          text: `[${l.time}] [${l.type.toUpperCase()}] ${l.msg}`,
        }))
      );
      return;
    }

    if (cmd === 'admin' || cmd === '/admin') {
      if (onOpenAdmin) {
        appendLines([{ kind: 'out', text: 'Routing to Admin Panel...' }]);
        onClose?.();
        onOpenAdmin();
      } else {
        appendLines([{ kind: 'warn', text: 'Already inside Admin Terminal context.' }]);
      }
      return;
    }

    if (cmd === 'owner' || cmd === '/owner') {
      if (onOpenOwner) {
        appendLines([{ kind: 'out', text: 'Routing to Owner Panel...' }]);
        onClose?.();
        onOpenOwner();
      } else {
        appendLines([{ kind: 'warn', text: 'Already inside Owner Terminal context.' }]);
      }
      return;
    }

    appendLines([
      {
        kind: 'warn',
        text: `Unknown command "${raw}". Type "help" for available terminal commands.`,
      },
    ]);
  }

  const body = (
    <div
      data-testid="real-online-terminal"
      className="overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[#080304] text-[#f9f1f2] shadow-2xl"
    >
      {/* Terminal Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-red-900/50 bg-gradient-to-r from-[#170609] via-[#100406] to-[#170609] px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-500/45 bg-red-950/50">
            <Terminal className="h-4 w-4 text-red-500" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono-tabular text-[11px] font-bold tracking-widest text-red-400 uppercase">
                {titleLabel}
              </span>
              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/40 px-2 py-0.5 font-mono-tabular text-[10px] font-bold text-emerald-400">
                <Radio className="h-2.5 w-2.5 animate-pulse" />
                ONLINE: {data?.onlineCount ?? 0}
              </span>
            </div>
            <p className="font-mono-tabular mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#a68b91]">
              <span className="inline-flex items-center gap-1">
                <Database className="h-3 w-3 text-red-400" />
                DB: {(data?.dbBackend || 'local').toUpperCase()}
              </span>
              <span aria-hidden="true">·</span>
              <span>UPTIME: {formatUptime(data?.uptimeSec ?? 0)}</span>
              <span aria-hidden="true">·</span>
              <span>DEVICES: {data?.totalDevices ?? 0}</span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refreshTerminal(true)}
            aria-label="Refresh terminal telemetry"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-900/60 bg-[#14070a] px-2.5 font-mono-tabular text-[11px] font-semibold text-red-300 transition hover:border-red-500 cursor-pointer"
          >
            <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} />
            Sync
          </button>

          {onOpenAdmin && (
            <button
              type="button"
              onClick={() => {
                onClose?.();
                onOpenAdmin();
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-red-600 px-3 font-mono-tabular text-[11px] font-bold text-white transition hover:bg-red-700 cursor-pointer whitespace-nowrap"
            >
              <Shield className="h-3.5 w-3.5" />
              Open Admin Panel
            </button>
          )}

          {onOpenOwner && (
            <button
              type="button"
              onClick={() => {
                onClose?.();
                onOpenOwner();
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-red-500/50 bg-red-950/40 px-3 font-mono-tabular text-[11px] font-bold text-red-300 transition hover:bg-red-600 hover:text-white cursor-pointer whitespace-nowrap"
            >
              <Crown className="h-3.5 w-3.5" />
              Owner Panel
            </button>
          )}

          {mode === 'modal' && onClose && (
            <button
              type="button"
              aria-label="Close Real Online Terminal"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-900/60 bg-[#14070a] text-[#a68b91] transition hover:border-red-500 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Real-Time Telemetry Bar */}
      <div className="grid grid-cols-5 divide-x divide-red-950/70 border-b border-red-900/40 bg-[#0d0507] text-center font-mono-tabular">
        {[
          { label: 'VISITS', val: data?.visits ?? 0 },
          { label: 'DOWNLOADS', val: data?.downloads ?? 0 },
          { label: 'MODS', val: data?.modsCount ?? 0 },
          { label: 'LOVES', val: data?.loves ?? 0 },
          { label: 'RATINGS', val: data?.ratings ?? 0 },
        ].map((metric) => (
          <div key={metric.label} className="px-2 py-2.5">
            <p className="text-[10px] font-semibold tracking-wider text-[#a68b91]">{metric.label}</p>
            <p className="mt-0.5 text-sm font-bold text-red-400">{metric.val}</p>
          </div>
        ))}
      </div>

      {/* Live Online Devices + Event Stream */}
      <div className="grid gap-0 divide-y divide-red-900/40 md:grid-cols-2 md:divide-x md:divide-y-0">
        {/* Online Devices Pane */}
        <div className="p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono-tabular flex items-center gap-1.5 text-[11px] font-bold tracking-wider text-red-400 uppercase">
              <Wifi className="h-3.5 w-3.5" />
              Real Online Devices ({data?.onlineCount ?? 0})
            </span>
          </div>
          <div className="max-h-40 space-y-1.5 overflow-y-auto font-mono-tabular text-xs">
            {!data || data.onlineDevices.length === 0 ? (
              <p className="py-4 text-center text-[11px] text-[#a68b91]">
                Waiting for active device heartbeat...
              </p>
            ) : (
              data.onlineDevices.map((dev, idx) => (
                <div
                  key={`${dev.name}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-red-950/60 bg-[#120609] px-2.5 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" />
                    <span className="truncate font-semibold text-white">{dev.name}</span>
                    <span className="truncate text-[11px] text-[#a68b91]">
                      {dev.device} · {dev.version}
                    </span>
                  </div>
                  <span className="shrink-0 text-[10px] text-red-300">
                    {getFlagEmoji(dev.country)} {timeAgo(dev.lastSeen)}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Live Event Stream Pane */}
        <div className="p-3.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono-tabular flex items-center gap-1.5 text-[11px] font-bold tracking-wider text-red-400 uppercase">
              <Activity className="h-3.5 w-3.5" />
              Live Event Stream
            </span>
          </div>
          <div className="max-h-40 space-y-1 overflow-y-auto font-mono-tabular text-[11px]">
            {!data || data.logs.length === 0 ? (
              <p className="py-4 text-center text-[#a68b91]">No terminal events logged yet.</p>
            ) : (
              data.logs.slice(0, 15).map((log, i) => (
                <div
                  key={`${log.time}-${i}`}
                  className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-[#14070a]"
                >
                  <span className="shrink-0 text-[#a68b91]">{log.time}</span>
                  <span className="shrink-0 rounded border border-red-500/35 bg-red-950/40 px-1.5 py-0.5 text-[9px] font-bold uppercase text-red-400">
                    {log.type}
                  </span>
                  <span className="truncate text-[#f9f1f2]">{log.msg}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Interactive Terminal CLI */}
      <div className="border-t border-red-900/40 bg-[#050203] p-3 font-mono-tabular text-xs">
        <div className="mb-2 max-h-28 space-y-1 overflow-y-auto">
          {cliLines.map((line) => (
            <div
              key={line.id}
              className={
                line.kind === 'cmd'
                  ? 'font-bold text-red-400'
                  : line.kind === 'warn'
                  ? 'text-amber-400'
                  : 'text-emerald-400/95'
              }
            >
              {line.text}
            </div>
          ))}
          <div ref={outputEndRef} />
        </div>

        <form onSubmit={handleRunCommand} className="flex items-center gap-2 border-t border-red-950/70 pt-2">
          <span className="shrink-0 font-bold text-red-500">root@darkgpt:~$</span>
          <input
            type="text"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            placeholder="status | online | logs | admin | owner | clear"
            aria-label="Terminal command input"
            className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-[#6b5358] outline-none"
          />
          <button
            type="submit"
            className="rounded border border-red-500/45 bg-red-950/40 px-2.5 py-1 text-[11px] font-bold text-red-300 transition hover:bg-red-600 hover:text-white cursor-pointer"
          >
            Run
          </button>
        </form>
      </div>
    </div>
  );

  if (mode === 'modal') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="DARKRED Real Online Terminal"
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 sm:p-5 backdrop-blur-xs"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose?.();
        }}
      >
        <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto">{body}</div>
      </div>
    );
  }

  return body;
}
