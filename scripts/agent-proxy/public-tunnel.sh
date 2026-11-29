#!/bin/sh
# Туннель claude.neo3.ru: Cloudflare -> Caddy на сервере Мити -> 127.0.0.1:13005 -> этот ssh -R -> Neo3 на маке.
# Запускает LaunchAgent com.dimasik.neo3-public-tunnel (KeepAlive, повтор через 10 с).
#
# 29.11: после смены сети (переключение роутера) прежняя сессия на сервере оставалась
# живой и держала порт 13005 — новый туннель получал «remote port forwarding failed»
# и падал по кругу, пока сессию не убивали руками. launchd запускает этот скрипт, только
# когда прежнего туннеля с мака уже нет, поэтому любой, кто сейчас держит порт на сервере, —
# осиротевшая сессия. Освобождаем порт и только потом поднимаем туннель.
# Вторая страховка — ClientAliveInterval 15 на сервере (/etc/ssh/sshd_config.d/50-clientalive.conf).
set -u
SSH="${NEO3_PUBLIC_TUNNEL_SSH:-/usr/bin/ssh}"
HOST="${NEO3_PUBLIC_TUNNEL_HOST:-mitya-vps}"
RPORT="${NEO3_PUBLIC_TUNNEL_PORT:-13005}"
TARGET="${NEO3_PUBLIC_TUNNEL_TARGET:-100.96.100.39:3005}"
ts() { date '+%Y-%m-%d %H:%M:%S'; }

case "$RPORT" in ''|*[!0-9]*) echo "$(ts) неверный порт: $RPORT"; exit 2 ;; esac

# Освободить порт на сервере. Ошибка (нет сети) не мешает попытке ниже.
freed=$("$SSH" -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes "$HOST" \
  "p=\$(ss -tlnpH 'sport = :$RPORT' | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u | tr '\n' ' '); \
   if [ -n \"\$p\" ]; then kill \$p; sleep 1; echo \"\$p\"; fi" 2>/dev/null)
[ -n "$freed" ] && echo "$(ts) порт $RPORT был занят зависшей сессией (pid $freed) — освобождён"

echo "$(ts) поднимаю туннель $RPORT -> $TARGET"
exec "$SSH" -N -T \
  -o BatchMode=yes -o ExitOnForwardFailure=yes -o ConnectTimeout=10 \
  -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o StrictHostKeyChecking=yes \
  -R "127.0.0.1:$RPORT:$TARGET" "$HOST"
