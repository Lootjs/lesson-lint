# Recipe: the agent writes `<button>` instead of your `Button`

Your UI kit has a `Button`, a line in CLAUDE.md says to use it, and the agent still writes `<button className="...">`.
This rule reports each new one right after the edit and names the component to use.

For Vue templates, take [no-raw-button-vue](no-raw-button-vue.md).

```sh
npm i -D lesson-lint
npx lesson-lint init                     # for other agents: --agent codex or --agent antigravity
npx lesson-lint recipe no-raw-button     # a draft in .lessons/drafts/
```

Replace the two `EDIT_ME` placeholders: where `Button` comes from, and the folder that implements the kit. The command needs
lesson-lint 0.2.0. With an older version, save this as `.lessons/drafts/no-raw-button.yml` yourself:

```yaml
id: no-raw-button
language: Tsx
# Where your Button is imported from, such as @acme/ui.
message: Use Button from EDIT_ME_BUTTON_IMPORT instead of a raw <button>. If it cannot do what you need, ask the user.
severity: error
files: ['**/*.tsx', '**/*.jsx']
# The folder that implements the UI kit, such as src/components/ui: it has to render a real <button>. Remove the entry
# if the kit is a package. Add other folders that may do the same, such as an embeddable widget.
ignores: ['EDIT_ME_KIT_FOLDER/**', '**/__tests__/**', '**/*.test.*', '**/*.spec.*', '**/*.stories.*']
# Not caught: a clickable <div> or <span>, and a button imported from another library.
rule:
  any: [{ kind: jsx_opening_element }, { kind: jsx_self_closing_element }]
  has: { field: name, regex: '^button$' }
  # <button type="submit" hidden /> lets Enter submit a form and shows nothing.
  not:
    all:
      - has: { kind: jsx_attribute, regex: '^type="submit"$' }
      - has: { kind: jsx_attribute, regex: '^hidden(=\{true\})?$' }
metadata:
  origin: lesson-lint recipe no-raw-button
  languages: [JavaScript]
  lesson: Use the UI kit's Button, not a raw <button> (React).
  reason: A raw button misses the kit's styles, sizes, loading and focus states, and reviews keep asking for the component.
  # For ESLint and oxlint, see lesson-lint export.
  selector: 'JSXOpeningElement[name.name="button"]:not(:has(> JSXAttribute[name.name="type"][value.value="submit"]):has(> JSXAttribute[name.name="hidden"]:matches([value=null], [value.expression.value=true])))'
tests:
  invalid:
    - const a = <button onClick={save}>Save</button>
    - const a = <button type="submit">Save</button>
    - const a = <button />
    - const a = <button type="submit" hidden={!open}>Save</button>
  valid:
    - const a = <Button onClick={save}>Save</Button>
    - const a = <ButtonLink to="/plans">Plans</ButtonLink>
    - const a = <UI.button />
    - const a = <button type="submit" hidden />
    - const a = <button type="submit" hidden={true} />
```

Then check it on your project and save it:

```sh
npx lesson-lint try .lessons/drafts/no-raw-button.yml    # lists every raw button in the project
npx lesson-lint add .lessons/drafts/no-raw-button.yml --baseline
```

`--baseline` freezes the buttons you already have, once the draft's `review:` section marks them. Your agent can do this
with the `lesson-to-rule` skill.

## Do you need lesson-lint for this?

ESLint finds the same buttons: on Lago's code both reported the same 12. If people write most of the code, put the
`selector` above into a `no-restricted-syntax` entry, or use `react/forbid-elements`. lesson-lint adds three things:

- the agent hears about the button right after the edit, not from CI;
- the agent can't loosen the rule on its own;
- old buttons are frozen one by one. ESLint's suppressions count per file, so when an old `<button>` goes and a new one
  appears in the same file, ESLint passes and lesson-lint reports the new one.

## Before you start cleaning up

Use this rule for new code. Don't ask the agent to replace every old button: the kit often has no match for it.
[Onyx](https://github.com/onyx-dot-app/onyx/pull/16241) tried with 58 raw buttons, inputs and other elements, and only 2
had a replacement that kept the look and behaviour. Their `Button` took a text label only, while 25 places needed icons,
avatars or layout inside. Such a list is a good plan for the kit.

If a new raw button is right, add its file to `ignores`. There is no inline comment that turns the rule off.

It does not catch a clickable `<div>` or `<span>`, or a button imported from another library.

## How it did on open projects

Checked on 2027-01-01 against the TypeScript parser of ESLint: nothing missed and nothing extra.

| project | raw buttons in app code |
|---|---|
| [Lago](https://github.com/getlago/lago-front/pull/4530), before its own rule | 12 in 9 files |
| [Onyx](https://github.com/onyx-dot-app/onyx/pull/16234), when it added its own rule | 35 in 28 files |

Both teams wrote a rule like this for themselves in October 2026. On 2027-01-01 the code had two exceptions for a new raw
button in Onyx and none in Lago, so on new code it rarely gets in the way.
