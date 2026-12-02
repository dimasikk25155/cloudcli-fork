#!/usr/bin/env bash
# update-engines.sh — keep every coding-agent CLI current for the Neo3 Agent
# System (CloudCLI fork). Run nightly by launchd
# (com.dimasik.cloudcli-engine-update, 04:30); also safe to run by hand.
# The CLIs are spawned fresh per run, so no Neo3 restart is needed afterwards.
#
# Each engine is updated with its own official mechanism and logged. A failed
# engine never aborts the others. Logs: ~/.cloudcli/engine-update.log
set -u

# launchd hands us a minimal PATH — put node/npm (/usr/local or brew) and the
# standalone-installed CLIs (~/.local/bin) back so every tool resolves.
export PATH="${HOME}/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

LOG="${HOME}/.cloudcli/engine-update.log"
mkdir -p "$(dirname "$LOG")"
log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" | tee -a "$LOG"; }

log "=== engine update: start ==="

# Claude Code — standalone binary, self-updater.
if command -v claude >/dev/null 2>&1; then
  if claude update >>"$LOG" 2>&1; then
    log "claude   -> $(claude --version 2>/dev/null | awk '{print $1}')"
  else
    log "claude   -> UPDATE FAILED (see log)"
  fi
fi

# npm-global engines — reinstall @latest (no-op when already current).
for entry in "@openai/codex:codex" "opencode-ai:opencode"; do
  pkg="${entry%%:*}"; bin="${entry##*:}"
  command -v "$bin" >/dev/null 2>&1 || continue
  if npm install -g "${pkg}@latest" >>"$LOG" 2>&1; then
    log "${bin} -> $(${bin} --version 2>/dev/null | head -1)"
  else
    log "${bin} -> UPDATE FAILED (see log)"
  fi
done

# Grok Build — standalone binary, self-updater (`grok update` is a no-op when
# current). 22.09.2026: it sat on 1.0.25 for three weeks while 4.7 shipped —
# this line is why the model picker now follows the CLI instead of the code.
if command -v grok >/dev/null 2>&1; then
  if grok update >>"$LOG" 2>&1; then
    log "grok     -> $(grok --version 2>/dev/null | awk '{print $2}')"
  else
    log "grok     -> UPDATE FAILED (see log)"
  fi
fi

# Cursor Agent — official installer is idempotent and updates in place.
if command -v cursor-agent >/dev/null 2>&1; then
  if curl https://cursor.com/install -fsS 2>>"$LOG" | bash >>"$LOG" 2>&1; then
    log "cursor-agent -> $(cursor-agent --version 2>/dev/null | head -1)"
  else
    log "cursor-agent -> UPDATE FAILED (see log)"
  fi
fi

# Kimi Code — installed via its own installer; no unattended update here (the
# installer URL/flow can change and the account may be inactive). Just report.
if [ -x "${HOME}/.kimi-code/bin/kimi" ]; then
  log "kimi     -> present $("${HOME}/.kimi-code/bin/kimi" --version 2>/dev/null | head -1) (manual installer update only)"
fi

# Upstream updaters replace launchers: restore the agent-only proxy wrappers, but only
# while the bridge is on (its tunnel LaunchAgent exists). off.sh removes it, so a
# switched-off bridge stays off. The installer never touches the macOS system proxy.
AGENT_PROXY_INSTALLER="${HOME}/.local/share/neo3-agent-proxy/install.py"
if [ -f "$AGENT_PROXY_INSTALLER" ] && [ -f "${HOME}/Library/LaunchAgents/com.dimasik.neo3-agent-tunnel.plist" ]; then
  if python3 "$AGENT_PROXY_INSTALLER" >>"$LOG" 2>&1; then
    log "agent proxy -> launchers restored"
  else
    log "agent proxy -> RESTORE FAILED (see log)"
  fi
fi

# Под обёрткой моста настоящая программа — ссылка `<имя>.neo3-direct`. Родные
# обновлялки Claude и Grok её не переключают: Claude качал версии, но сидел на
# 2.1.321 с 11.11 и копил их (12 шт., 4,4 ГБ), `grok update` падал на чтении
# ссылки, хотя новая сборка уже скачана. Переключаем на свежую сами и оставляем
# KEEP_VERSIONS последних плюс открытые процессами.
KEEP_VERSIONS=3
relink_newest() {  # name link_path versions_dir glob link_prefix
  local name="$1" link="$2" dir="$3" glob="$4" prefix="$5"
  [ -L "$link" ] || return 0
  local newest="" current candidate
  current="$(basename "$(readlink "$link")")"
  # Свежайшая, которая запускается; не новее текущей — ничего не трогаем.
  for candidate in $(cd "$dir" 2>/dev/null && ls -1 $glob 2>/dev/null | sort -rV); do
    [ "$candidate" = "$current" ] && { newest="$current"; break; }
    if "$dir/$candidate" --version >/dev/null 2>&1; then newest="$candidate"; break; fi
    log "$name -> $candidate does not start, skipped"
  done
  [ -n "$newest" ] || newest="$current"
  if [ "$newest" != "$current" ]; then
    ln -sfn "${prefix}${newest}" "$link.tmp" && mv -f "$link.tmp" "$link"
    log "$name -> switched $current -> $newest"
  fi
  local keep old
  keep="$( (cd "$dir" && ls -1 $glob | sort -V | tail -n "$KEEP_VERSIONS"; echo "$newest"; echo "$current") | sort -u)"
  for old in $(cd "$dir" && ls -1 $glob | sort -V); do
    printf '%s\n' "$keep" | grep -qxF "$old" && continue
    lsof -t "$dir/$old" >/dev/null 2>&1 && continue
    rm -f "$dir/$old" && log "$name -> removed old $old"
  done
}
relink_newest claude "${HOME}/.local/bin/claude.neo3-direct" "${HOME}/.local/share/claude/versions" '[0-9]*' "${HOME}/.local/share/claude/versions/"
relink_newest grok "${HOME}/.grok/bin/grok.neo3-direct" "${HOME}/.grok/downloads" 'grok-[0-9]*-macos-aarch64' "../downloads/"
if [ -L "${HOME}/.grok/bin/agent" ] && [ -L "${HOME}/.grok/bin/grok.neo3-direct" ]; then
  ln -sfn "$(readlink "${HOME}/.grok/bin/grok.neo3-direct")" "${HOME}/.grok/bin/agent.tmp" && mv -f "${HOME}/.grok/bin/agent.tmp" "${HOME}/.grok/bin/agent"
fi

log "=== engine update: done ==="
