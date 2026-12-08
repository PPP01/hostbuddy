// Wert der Option »Neue Gruppe …«; kann kein Gruppenname sein, weil Steuerzeichen verboten sind.
export const NEW_GROUP = '\u0000neu';

export function groupPayload(choice, newName) {
  return choice === NEW_GROUP ? { newGroup: newName.trim() } : { group: choice };
}

const text = (value) => String(value ?? '').trim();

/**
 * Baut die Optionen für POST /api/hosts aus den Formularfeldern: HostName, User, Port,
 * IdentityFile (Schlüsselname unter ~/.ssh), dann `extra` ohne Zeilen mit leerem Schlüssel.
 * Leere Grundfelder entfallen. Zu einem Schlüssel kommt IdentitiesOnly yes, sofern `extra`
 * es nicht selbst setzt und `addIdentitiesOnly` gilt (beim Bearbeiten nur bei geändertem Schlüssel).
 */
export function optionsFromForm(form, { addIdentitiesOnly = true } = {}) {
  const extra = (form.extra ?? []).filter((o) => text(o.key) !== '');
  const options = [];
  for (const [key, value] of [['HostName', form.hostName], ['User', form.user], ['Port', form.port]]) {
    if (text(value) !== '') options.push({ key, value: text(value) });
  }
  if (text(form.identityFile) !== '') {
    options.push({ key: 'IdentityFile', value: `~/.ssh/${text(form.identityFile)}` });
    if (addIdentitiesOnly && !extra.some((o) => text(o.key).toLowerCase() === 'identitiesonly')) {
      options.push({ key: 'IdentitiesOnly', value: 'yes' });
    }
  }
  for (const o of extra) options.push({ key: text(o.key), value: o.value });
  return options;
}

// Gängige SSH-Optionen für die Datalist »Weitere Optionen«; freie Eingabe bleibt möglich.
export const SSH_OPTIONS = [
  'AddKeysToAgent', 'Compression', 'ConnectTimeout', 'ControlMaster', 'ControlPath', 'ControlPersist',
  'DynamicForward', 'ForwardAgent', 'IdentitiesOnly', 'LocalForward', 'LogLevel', 'PreferredAuthentications',
  'ProxyCommand', 'ProxyJump', 'PubkeyAuthentication', 'RemoteCommand', 'RemoteForward', 'RequestTTY',
  'ServerAliveCountMax', 'ServerAliveInterval', 'SetEnv', 'StrictHostKeyChecking', 'UserKnownHostsFile'
];

/**
 * Gegenstück zu optionsFromForm: füllt das Formular aus einem Host (null = leeres Formular). HostName, User
 * und Port kommen aus der jeweils ersten Zeile; IdentityFile nur, wenn er `~/.ssh/<name>` mit bekanntem
 * Schlüssel `<name>` ist. Alles Übrige bleibt in Dateireihenfolge in `extra`. `remote` (VS Code Remote anbieten)
 * ist keine SSH-Option und kommt vom Host (Standard `true`), ebenso `configOnly` (Nur Konfiguration, Standard `false`).
 */
export function formFromHost(host, keys) {
  const form = { alias: host?.alias ?? '', hostName: '', user: '', port: '', identityFile: '', remote: host?.remote !== false, configOnly: Boolean(host?.configOnly), extra: [] };
  const basics = { hostname: 'hostName', user: 'user', port: 'port' };
  const seen = new Set();
  let identityTaken = false;
  for (const { key, value } of host?.options ?? []) {
    const lower = key.toLowerCase();
    const field = basics[lower];
    if (field && !seen.has(lower)) {
      seen.add(lower);
      form[field] = value;
      continue;
    }
    const name = value.startsWith('~/.ssh/') ? value.slice('~/.ssh/'.length) : '';
    if (lower === 'identityfile' && !identityTaken && name !== '' && keys.includes(name)) {
      identityTaken = true;
      form.identityFile = name;
      continue;
    }
    form.extra.push({ key, value });
  }
  return form;
}
