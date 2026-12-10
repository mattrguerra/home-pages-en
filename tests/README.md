# Tests

- `npm run build`: type check, production build and bundle check.
- `npm run lint`: lint.
- `npm test`: widget integration tests. Self-contained; no fixture vault and no network needed.
- `npm run test:sorting`: loads `HomeView` in a real browser and checks card and page sorting, saving, DOM/config preservation, single-column and mixed-width layouts, touch/pen input, cancel and auto-scroll.

The sorting test uses an installed Playwright. If it is not on this project's module path, set `HOME_PAGES_PLAYWRIGHT_MODULE` to the absolute path of the Playwright package. It uses Playwright Chromium by default; set `HOME_PAGES_TEST_BROWSER=msedge` or `chrome` to use an installed browser instead. The Obsidian module comes from the stub in this folder; the tests never start Obsidian or touch real page data.
