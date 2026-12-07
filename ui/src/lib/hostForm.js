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
 * es nicht selbst setzt.
 */
export function optionsFromForm(form) {
  const extra = (form.extra ?? []).filter((o) => text(o.key) !== '');
  const options = [];
  for (const [key, value] of [['HostName', form.hostName], ['User', form.user], ['Port', form.port]]) {
    if (text(value) !== '') options.push({ key, value: text(value) });
  }
  if (text(form.identityFile) !== '') {
    options.push({ key: 'IdentityFile', value: `~/.ssh/${text(form.identityFile)}` });
    if (!extra.some((o) => text(o.key).toLowerCase() === 'identitiesonly')) {
      options.push({ key: 'IdentitiesOnly', value: 'yes' });
    }
  }
  for (const o of extra) options.push({ key: text(o.key), value: o.value });
  return options;
}
