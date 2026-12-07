export function createSettingsHeader({ doc = document, titleText = '', version = '' } = {}) {
  const header = doc.createElement('div');
  header.classList.add('center');

  const title = doc.createElement('h1');
  title.textContent = titleText;
  header.appendChild(title);

  const normalizedVersion = String(version || '').trim();
  if (normalizedVersion) {
    const versionBadge = doc.createElement('span');
    versionBadge.classList.add('ytaf-ui-version');
    versionBadge.textContent = normalizedVersion;
    header.appendChild(versionBadge);
  }

  return header;
}
