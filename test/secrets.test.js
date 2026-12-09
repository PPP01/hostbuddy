import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSecrets } from '../server/secrets.js';

// Hilfsfunktion: ein gefälschtes run, das alle Aufrufe aufzeichnet
// und das angegebene Ergebnis liefert; first() ist der eigentliche Aufruf, weitere räumen den alten Namen auf.
function fakeRun(result) {
  const calls = [];
  const fn = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return result;
  };
  fn.first = () => calls[0];
  return fn;
}

// Simulierter Schlüsselbund: Einträge nach application/kind/host; protokolliert alle Argumentlisten.
function keyringRun({ failStore = false } = {}) {
  const entries = new Map();
  const log = [];
  const keyOf = (args) => {
    const a = args.filter((x) => !x.startsWith('--'));
    const attrs = Object.fromEntries([[a[1], a[2]], [a[3], a[4]], [a[5], a[6]]]);
    return `${attrs.application}|${attrs.kind}|${attrs.host}`;
  };
  const fn = async (cmd, args, opts) => {
    log.push(args);
    const key = keyOf(args);
    const ok = { code: 0, signal: null, stdout: '', stderr: '', timedOut: false };
    if (args[0] === 'lookup') {
      return entries.has(key) ? { ...ok, stdout: entries.get(key).password } : { ...ok, code: 1 };
    }
    if (args[0] === 'store') {
      if (failStore) return { ...ok, code: 1, stderr: 'kaputt' };
      entries.set(key, { password: opts.input, label: args[1] });
      return ok;
    }
    if (args[0] === 'clear') {
      entries.delete(key);
      return ok;
    }
    throw new Error(`unerwartet: ${args[0]}`);
  };
  fn.entries = entries;
  fn.log = log;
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
      const { cmd, args, opts } = run.first();
      assert.equal(cmd, 'secret-tool');
      assert.deepEqual(args, [
        'store',
        '--label=HostBuddy: SMB nas',
        'application', 'hostbuddy',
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
      const { args } = run.first();
      // Label behält die Originalschreibweise
      assert.ok(
        args.includes('--label=HostBuddy: SMB NasHome.local'),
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
      const { cmd, args, opts } = run.first();
      assert.equal(cmd, 'secret-tool');
      assert.deepEqual(args, ['lookup', 'application', 'hostbuddy', 'kind', 'smb', 'host', 'nas']);
      assert.equal(opts.timeoutMs, 30000);
      assert.deepEqual(opts.env, { LC_ALL: 'C' });
    });
  });

  describe('remove', () => {
    it('remove ruft clear auf', async () => {
      const run = fakeRun({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false });
      const secrets = createSecrets({ run });
      await secrets.remove({ kind: 'smb', host: 'nas' });
      const { cmd, args, opts } = run.first();
      assert.equal(cmd, 'secret-tool');
      assert.deepEqual(args, ['clear', 'application', 'hostbuddy', 'kind', 'smb', 'host', 'nas']);
      assert.equal(opts.timeoutMs, 5000);
      assert.deepEqual(opts.env, { LC_ALL: 'C' });
    });
  });

  describe('Übernahme aus früheren Namen', () => {
    const OLD = 'hostdock|ssh|docker1';
    const OLDEST = 'ssh-mounter|ssh|docker1';
    const NEW = 'hostbuddy|ssh|docker1';

    it('findet ein Passwort nur unter hostdock und zieht es um', async () => {
      const run = keyringRun();
      run.entries.set(OLD, { password: 'pw', label: 'alt' });
      const secrets = createSecrets({ run });
      assert.equal(await secrets.get({ kind: 'ssh', host: 'docker1' }), 'pw');
      assert.deepEqual([...run.entries.keys()], [NEW]);
      assert.equal(run.entries.get(NEW).label, '--label=HostBuddy: SSH docker1');
      assert.equal(run.log.some((args) => args.includes('pw')), false);
    });

    it('findet ein Passwort nur unter ssh-mounter und zieht es um', async () => {
      const run = keyringRun();
      run.entries.set(OLDEST, { password: 'pw', label: 'alt' });
      const secrets = createSecrets({ run });
      assert.equal(await secrets.get({ kind: 'ssh', host: 'docker1' }), 'pw');
      assert.deepEqual([...run.entries.keys()], [NEW]);
      assert.equal(run.entries.get(NEW).password, 'pw');
      assert.equal(run.log.some((args) => args.includes('pw')), false);
    });

    it('bevorzugt hostdock vor ssh-mounter und räumt beide weg', async () => {
      const run = keyringRun();
      run.entries.set(OLD, { password: 'a', label: 'alt' });
      run.entries.set(OLDEST, { password: 'b', label: 'alt' });
      const secrets = createSecrets({ run });
      assert.equal(await secrets.get({ kind: 'ssh', host: 'docker1' }), 'a');
      assert.deepEqual([...run.entries.keys()], [NEW]);
      assert.equal(run.entries.get(NEW).password, 'a');
    });

    it('sucht keinen alten Namen, wenn der neue Eintrag existiert', async () => {
      const run = keyringRun();
      run.entries.set(NEW, { password: 'neu', label: 'x' });
      run.entries.set(OLD, { password: 'alt', label: 'x' });
      run.entries.set(OLDEST, { password: 'alt', label: 'x' });
      const secrets = createSecrets({ run });
      assert.equal(await secrets.get({ kind: 'ssh', host: 'docker1' }), 'neu');
      assert.equal(run.log.length, 1);
    });

    it('Label lautet »HostBuddy: SSH docker1«', async () => {
      const run = keyringRun();
      await createSecrets({ run }).set({ kind: 'ssh', host: 'docker1', password: 'pw' });
      assert.equal(run.entries.get(NEW).label, '--label=HostBuddy: SSH docker1');
    });

    it('liefert null, wenn es unter keinem Namen ein Passwort gibt', async () => {
      const run = keyringRun();
      const secrets = createSecrets({ run });
      assert.equal(await secrets.get({ kind: 'ssh', host: 'docker1' }), null);
    });

    it('liefert das alte Passwort auch, wenn das Umziehen scheitert', async () => {
      const run = keyringRun({ failStore: true });
      run.entries.set(OLD, { password: 'pw', label: 'alt' });
      const secrets = createSecrets({ run });
      assert.equal(await secrets.get({ kind: 'ssh', host: 'docker1' }), 'pw');
      assert.ok(run.entries.has(OLD));
    });

    it('set und remove entfernen Einträge unter beiden alten Namen', async () => {
      const run = keyringRun();
      run.entries.set(OLD, { password: 'alt', label: 'alt' });
      run.entries.set(OLDEST, { password: 'alt', label: 'alt' });
      const secrets = createSecrets({ run });
      await secrets.set({ kind: 'ssh', host: 'docker1', password: 'neu' });
      assert.deepEqual([...run.entries.keys()], [NEW]);
      assert.equal(run.entries.get(NEW).password, 'neu');

      run.entries.set(OLD, { password: 'alt', label: 'alt' });
      run.entries.set(OLDEST, { password: 'alt', label: 'alt' });
      await secrets.remove({ kind: 'ssh', host: 'docker1' });
      assert.equal(run.entries.size, 0);
    });

    it('remove entfernt neuen und alten Eintrag', async () => {
      const run = keyringRun();
      run.entries.set(OLD, { password: 'alt', label: 'alt' });
      run.entries.set(NEW, { password: 'neu', label: 'neu' });
      const secrets = createSecrets({ run });
      await secrets.remove({ kind: 'ssh', host: 'docker1' });
      assert.equal(run.entries.size, 0);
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
