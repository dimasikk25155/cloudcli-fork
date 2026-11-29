"""public-tunnel.sh на подставном ssh: сначала освобождает порт на сервере, потом поднимает -R.
Сеть и настоящие серверы не используются."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parent / 'public-tunnel.sh'

# Первый вызов (команда на сервере) печатает pid из $FREED; второй (-N) просто выходит.
FAKE_SSH = r'''#!/bin/sh
printf '%s\n' "$*" >> "$STATE/calls.log"
case " $* " in
  *" -N "*) exit 0 ;;
  *) [ -n "${FAIL_CLEANUP:-}" ] && exit 255; printf '%s' "${FREED:-}" ;;
esac
'''


class PublicTunnelTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.state = Path(self.temp.name)
        self.ssh = self.state / 'ssh'
        self.ssh.write_text(FAKE_SSH)
        self.ssh.chmod(0o755)

    def run_script(self, **extra):
        env = {**os.environ, 'STATE': str(self.state), 'NEO3_PUBLIC_TUNNEL_SSH': str(self.ssh), **extra}
        out = subprocess.run(['/bin/sh', str(SCRIPT)], env=env, capture_output=True, text=True, timeout=10)
        calls = (self.state / 'calls.log').read_text().splitlines()
        return out, calls

    def test_frees_port_before_tunnel(self):
        out, calls = self.run_script(FREED='762320 ')
        self.assertEqual(len(calls), 2)
        self.assertIn("sport = :13005", calls[0])
        self.assertIn('kill', calls[0])
        self.assertNotIn(' -N ', f' {calls[0]} ')
        self.assertIn('-R 127.0.0.1:13005:100.96.100.39:3005 mitya-vps', calls[1])
        self.assertIn('ExitOnForwardFailure=yes', calls[1])
        self.assertIn('освобождён', out.stdout)

    def test_quiet_when_port_free(self):
        out, calls = self.run_script()
        self.assertEqual(len(calls), 2)
        self.assertNotIn('освобождён', out.stdout)

    def test_cleanup_failure_still_starts_tunnel(self):
        out, calls = self.run_script(FAIL_CLEANUP='1')
        self.assertEqual(len(calls), 2)
        self.assertIn(' -N ', f' {calls[1]} ')

    def test_rejects_bad_port(self):
        out = subprocess.run(['/bin/sh', str(SCRIPT)], capture_output=True, text=True, timeout=10,
                             env={**os.environ, 'STATE': str(self.state), 'NEO3_PUBLIC_TUNNEL_SSH': str(self.ssh),
                                  'NEO3_PUBLIC_TUNNEL_PORT': '1; rm -rf /'})
        self.assertEqual(out.returncode, 2)
        self.assertFalse((self.state / 'calls.log').exists())


if __name__ == '__main__':
    unittest.main()
