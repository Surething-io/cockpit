// The form for a computer in the list. Checking a link and saving are main.mjs's;
// this file shows the form and what came back.
const api = window.cockpitDialog;
const $ = (id) => document.getElementById(id);

(async () => {
  const context = await api.context();
  if (!context) return;
  const { kind, strings: s, local } = context;
  const wantsLink = kind !== 'rename';
  const wantsName = kind !== 'link';
  const link = $('link');
  const name = $('name');
  const titles = { add: s.addComputer, link: s.newLinkTitle, rename: s.renameTitle };
  const actions = { add: s.addComputer, link: s.newLinkAction, rename: s.renameAction };

  $('title').textContent = titles[kind];
  $('local').hidden = !local;
  $('local-name').textContent = s.thisComputer;
  $('local-state').textContent = local?.installed ? s.localInstalled : s.localMissing;
  $('add-local').textContent = local?.installed ? s.addLocal : s.installAndAdd;
  $('link-field').hidden = !wantsLink;
  $('link-field').querySelector('label').textContent = s.linkLabel;
  link.placeholder = 'https://my-computer.example.ts.net/?token=…';
  $('link-hint').textContent = s.linkHint;
  $('name-field').hidden = !wantsName;
  $('name-field').querySelector('label').textContent = kind === 'add' ? s.nameOptional : s.nameLabel;
  $('name-hint').textContent = kind === 'add' ? s.nameHint : s.renameHint;
  name.value = kind === 'rename' ? context.name : '';
  $('cancel').textContent = s.cancel;
  $('submit').textContent = actions[kind];

  const start = name.value;
  const reportDirty = () => api.dirty(link.value !== '' || name.value !== start);
  link.addEventListener('input', reportDirty);
  name.addEventListener('input', reportDirty);

  const field = wantsLink ? link : name;
  const fieldError = $(`${field.id}-error`);
  const showProblem = (result) => {
    const onField = !!result?.error && result.field === true;
    fieldError.hidden = !onField;
    fieldError.textContent = onField ? s[result.error] : '';
    field.setAttribute('aria-invalid', String(onField));
    $('failure').hidden = !result?.error || onField;
    $('failure').textContent = result?.error && !onField ? s[result.error] : '';
    if (onField) field.focus();
  };
  const setPending = (pending) => {
    for (const input of [link, name]) input.readOnly = pending;
    for (const id of ['cancel', 'submit', 'add-local']) $(id).disabled = pending;
    $('submit').textContent = pending && wantsLink ? s.connecting : actions[kind];
  };

  $('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    showProblem(null);
    setPending(true);
    const result = await api.submit({ link: link.value, name: name.value });
    setPending(false);
    showProblem(result);
  });
  $('cancel').addEventListener('click', () => api.cancel());
  $('add-local').addEventListener('click', () => api.addLocal());
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) api.cancel();
  });

  new ResizeObserver(() => api.height($('form').getBoundingClientRect().height)).observe($('form'));
  field.focus();
  if (kind === 'rename') name.select();
})();
