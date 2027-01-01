# Recipe: the agent writes `<button>` instead of your button component (Vue)

The Vue version of [no-raw-button](no-raw-button.md), for the templates of `.vue` files. That page also says when ESLint is
enough and why not to replace every old button.

```sh
npm i -D lesson-lint
npx lesson-lint init                         # for other agents: --agent codex or --agent antigravity
npx lesson-lint recipe no-raw-button-vue     # a draft in .lessons/drafts/
```

Replace the two `EDIT_ME` placeholders: the name of your component, and the folder that implements the kit. The command needs
lesson-lint 0.2.0. With an older version, save this as `.lessons/drafts/no-raw-button-vue.yml` yourself:

```yaml
id: no-raw-button-vue
language: Html
# The name of your button component and where it comes from, such as AppButton from ~/components/ui.
message: Use EDIT_ME_BUTTON_COMPONENT instead of a raw <button>. If it cannot do what you need, ask the user.
severity: error
files: ['**/*.vue']
# The folder that implements the UI kit, such as src/components/ui: it has to render a real <button>. Remove the entry
# if the kit is a package. Add other folders that may do the same, such as an embeddable widget.
ignores: ['EDIT_ME_KIT_FOLDER/**', '**/__tests__/**', '**/*.story.vue']
# Not caught: a clickable <div> or <span>, and <component is="button">.
rule:
  any: [{ kind: start_tag }, { kind: self_closing_tag }]
  has: { kind: tag_name, regex: '^button$' }
  # <button type="submit" hidden /> lets Enter submit a form and shows nothing.
  not:
    all:
      - has: { kind: attribute, regex: '^type="submit"$' }
      - has: { kind: attribute, regex: '^hidden(="")?$' }
metadata:
  origin: lesson-lint recipe no-raw-button-vue
  lesson: Use the UI kit's Button, not a raw <button> (Vue templates).
  reason: A raw button misses the kit's styles, sizes, loading and focus states, and reviews keep asking for the component.
tests:
  invalid:
    - <template><button @click="save">Save</button></template>
    - <template><button type="submit">Save</button></template>
    - <template><button v-if="a > b" /></template>
    - <template><button type="submit" :hidden="!open">Save</button></template>
  valid:
    - <template><Button @click="save">Save</Button></template>
    - <template><button-link to="/plans">Plans</button-link></template>
    - <template><AppButton /></template>
    - <template><button type="submit" hidden /></template>
    - <script setup>const html = '<button>Save</button>'</script>
```

Then `npx lesson-lint try` the draft, and `npx lesson-lint add` it with `--baseline` to freeze the buttons you already have.

Template rules are not exported to ESLint or oxlint. They run in the hooks and in `lesson-lint scan`.

## How it did on open projects

Checked on 2027-01-01 against Vue's own compiler: nothing missed and nothing extra. The kit's folders, and in chatwoot the
widget, portal and survey apps, were ignored.

| project | raw buttons in app code | with more than text and an icon inside |
|---|---|---|
| [chatwoot](https://github.com/chatwoot/chatwoot) | 147 in 104 files | 44 |
| [n8n](https://github.com/n8n-io/n8n) | 164 in 103 files | 78 |

The last column is a rough count of the buttons a simple `Button` may not be able to replace.
