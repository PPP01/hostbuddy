import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSecrets } from '../server/secrets.js';

// Hilfsfunktion: ein gefälschtes run, das den letzten Aufruf aufzeichnet
// und das angegebene Ergebnis liefert.
function fakeRun(result) {
  let lastCmd, lastArgs, lastOpts;
  const fn = async (cmd, args, opts) => {
    lastCmd = cmd;
    lastArgs = args;
    lastOpts = opts;
    return result;
  };
  fn.last = () => ({ cmd: lastCmd, args: lastArgs, opts: lastOpts });
  return fn;
}

// Zählt, wie oft run aufgerufen wurde.
function countingRun(result) {
  let count = 0;
  const fn = async () => {
    count++;
    return result;
  };
  fn.callCount = () => count;
  return fn;
}

describe('createSecrets', () => {
  describe('set', () => {
    it('set ruft store mit Passwort ohne Zeilenumbruch auf stdin auf', async () => {
      const run = fakeRun({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false });
      const secrets = createSecrets({ run });
      await secrets.set({ kind: 'smb', host: 'nas', password: 'pw' });
      const { cmd, args, opts } = run.last();
      assert.equal(cmd, 'secret-tool');
      assert.deepEqual(args, [
        'store',
        '--label=ssh-mounter: SMB nas',
        'application', 'ssh-mounter',
        'kind', 'smb',
        'host', 'nas'
      ]);
      assert.equal(opts.input, 'pw');
      assert.equal(opts.timeoutMs, 30000);
    });

    it('set schreibt den Host klein', async () => {
      const run = fakeRun({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false });
      const secrets = createSecrets({ run });
      await secrets.set({ kind: 'smb', host: 'NasHome.local', password: 'pw' });
      const { args } = run.last();
      // Label behält die Originalschreibweise
      assert.ok(
        args.includes('--label=ssh-mounter: SMB NasHome.local'),
        `Label-Argument fehlt oder falsch: ${JSON.stringify(args)}`
      );
      // host-Attribut muss kleingeschrieben sein
      const hostIdx = args.indexOf('host');
      assert.ok(hostIdx >= 0, 'Attribut "host" fehlt');
      assert.equal(args[hostIdx + 1], 'nashome.local');
    });
  });

  describe('get', () => {
    it('get liefert Passwort, behält Leerzeichen und entfernt nur einen Zeilenumbruch', async () => {
      // Kein abschließendes \n → Passwort unverändert
      {
        const run = fakeRun({ code: 0, signal: null, stdout: ' pw ', stderr: '', timedOut: false });
        const result = await createSecrets({ run }).get({ kind: 'smb', host: 'nas' });
        assert.equal(result, ' pw ');
      }
      // Ein abschließendes \n → wird entfernt
      {
        const run = fakeRun({ code: 0, signal: null, stdout: 'pw\n', stderr: '', timedOut: false });
        const result = await createSecrets({ run }).get({ kind: 'smb', host: 'nas' });
        assert.equal(result, 'pw');
      }
      // Zwei abschließende \n → nur eines entfernt
      {
        const run = fakeRun({ code: 0, signal: null, stdout: 'pw\n\n', stderr: '', timedOut: false });
        const result = await createSecrets({ run }).get({ kind: 'smb', host: 'nas' });
        assert.equal(result, 'pw\n');
      }
    });

    it('get liefert null bei Exit 1 ohne stderr', async () => {
      const run = fakeRun({ code: 1, signal: null, stdout: '', stderr: '', timedOut: false });
      const result = await createSecrets({ run }).get({ kind: 'smb', host: 'nas' });
      assert.equal(result, null);
    });

    it('get wirft KEYRING_FAILED bei Exit 1 mit stderr und bei Exit 2', async () => {
      // Exit 1 mit stderr
      {
        const run = fakeRun({ code: 1, signal: null, stdout: '', stderr: 'Fehler', timedOut: false });
        await assert.rejects(
          () => createSecrets({ run }).get({ kind: 'smb', host: 'nas' }),
          (err) => { assert.equal(err.code, 'KEYRING_FAILED'); return true; }
        );
      }
      // Exit 2 (auch ohne stderr)
      {
        const run = fakeRun({ code: 2, signal: null, stdout: '', stderr: '', timedOut: false });
        await assert.rejects(
          () => createSecrets({ run }).get({ kind: 'smb', host: 'nas' }),
          (err) => { assert.equal(err.code, 'KEYRING_FAILED'); return true; }
        );
      }
    });

    it('get wirft NO_KEYRING bei ENOENT und TIMEOUT bei timedOut', async () => {
      // ENOENT → NO_KEYRING, Meldung enthält libsecret-tools
      {
        const run = fakeRun({ code: null, signal: null, stdout: '', stderr: '', timedOut: false, spawnError: 'ENOENT' });
        await assert.rejects(
          () => createSecrets({ run }).get({ kind: 'smb', host: 'nas' }),
          (err) => {
            assert.equal(err.code, 'NO_KEYRING');
            assert.ok(
              err.message.includes('libsecret-tools'),
              `Meldung enthält nicht "libsecret-tools": ${err.message}`
            );
            return true;
          }
        );
      }
      // timedOut → TIMEOUT
      {
        const run = fakeRun({ code: null, signal: null, stdout: '', stderr: '', timedOut: true });
        await assert.rejects(
          () => createSecrets({ run }).get({ kind: 'smb', host: 'nas' }),
          (err) => { assert.equal(err.code, 'TIMEOUT'); return true; }
        );
      }
    });

    it('get prüft lookup-Argumente und env', async () => {
      const run = fakeRun({ code: 0, signal: null, stdout: 'geheim', stderr: '', timedOut: false });
      const secrets = createSecrets({ run });
      await secrets.get({ kind: 'smb', host: 'nas' });
      const { cmd, args, opts } = run.last();
      assert.equal(cmd, 'secret-tool');
      assert.deepEqual(args, ['lookup', 'application', 'ssh-mounter', 'kind', 'smb', 'host', 'nas']);
      assert.equal(opts.timeoutMs, 30000);
      assert.deepEqual(opts.env, { LC_ALL: 'C' });
    });
  });

  describe('remove', () => {
    it('remove ruft clear auf', async () => {
      const run = fakeRun({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false });
      const secrets = createSecrets({ run });
      await secrets.remove({ kind: 'smb', host: 'nas' });
      const { cmd, args, opts } = run.last();
      assert.equal(cmd, 'secret-tool');
      assert.deepEqual(args, ['clear', 'application', 'ssh-mounter', 'kind', 'smb', 'host', 'nas']);
      assert.equal(opts.timeoutMs, 5000);
      assert.deepEqual(opts.env, { LC_ALL: 'C' });
    });
  });

  describe('Validierung', () => {
    it('lehnt ungültige Kinds, Hosts und Passwörter ab', async () => {
      const run = countingRun({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false });
      const secrets = createSecrets({ run });

      // Ungültiger kind
      await assert.rejects(
        () => secrets.get({ kind: 'ftp', host: 'nas' }),
        (err) => { assert.equal(err.code, 'INVALID'); return true; }
      );
      await assert.rejects(
        () => secrets.set({ kind: 'ftp', host: 'nas', password: 'pw' }),
        (err) => { assert.equal(err.code, 'INVALID'); return true; }
      );
      await assert.rejects(
        () => secrets.remove({ kind: 'ftp', host: 'nas' }),
        (err) => { assert.equal(err.code, 'INVALID'); return true; }
      );

      // Ungültiger SMB-Host
      await assert.rejects(
        () => secrets.get({ kind: 'smb', host: '-invalid' }),
        (err) => { assert.equal(err.code, 'INVALID'); return true; }
      );

      // Ungültiger SSH-Alias (beginnt mit Bindestrich)
      await assert.rejects(
        () => secrets.get({ kind: 'ssh', host: '-bad' }),
        (err) => { assert.equal(err.code, 'INVALID'); return true; }
      );

      // Leeres Passwort (isValidPassword verlangt ≥ 1 Byte)
      await assert.rejects(
        () => secrets.set({ kind: 'smb', host: 'nas', password: '' }),
        (err) => { assert.equal(err.code, 'INVALID'); return true; }
      );

      // run darf bei keinem dieser Fehler aufgerufen worden sein
      assert.equal(run.callCount(), 0);
    });
  });
});
