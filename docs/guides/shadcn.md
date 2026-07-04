# shadcn/ui

`@xue160709/omni-ui-shadcn` is optional. It provides shadcn/ui-compatible source components and registry recipes, not a required runtime dependency.

Use the runtime first:

```bash
npm install @xue160709/omni-ui-react
```

Then install registry items only if you want editable source files under `components/multimodal/*`.

Install published registry items with the shadcn CLI:

```bash
npx shadcn@latest add https://xue160709.github.io/omni-ui/r/multimodal-provider.json
```

During repository development, generated registry files are also served from `apps/demo-todo/public/r`:

```bash
npm run dev
npx shadcn@latest add http://127.0.0.1:5173/r/multimodal-provider.json
```

Registry items should import runtime APIs from `@xue160709/omni-ui-react` and styles from `@xue160709/omni-ui-react/styles.css`.
