# Project Instructions: De La Mora Business Services

## Collaborators & Commits
- **Owner**: Karla De La Mora (`Karla@DeLaMorabusiness.com` / GitHub: `karladelamora`).
- **Admin**: Wade Williams (`Waderaid@hotmail.com` / GitHub: `Waderaid`).
- **Auto-Commit & Push**: Whenever changes or improvements are made to website files in this workspace, **always automatically stage, commit, and push directly to `main`**. Use the local machine's configured user identity or detect whether Karla or Wade is the session user.
- Note: Avoid creating `.github/workflows/` files unless explicitly requested, as standard GitHub PATs require special `workflow` scope.

## Page Structure & Status
- **Live Page (`index.html`)**: Production live website with full services, pricing tiers, action plan, contact form, local SEO, Schema.org markup, Core Web Vitals image dimension optimization, and Google Tag (`GTM-MD4ZM8XW`).
- **Spanish Home Page (`es/index.html`)**: Served at `/es/`. Generated from `index.html`, never edited by hand. After every change to `index.html` (either language), run `node tools/build-es.mjs` and commit both files. Visible Spanish text lives in the `es` dictionary in `index.html`; Spanish search titles, descriptions and FAQ live in `tools/build-es.mjs`.
- **About Page (`about.html`)**: In-depth about page detailing Karla De La Mora's 20+ year background, methodology, and Deloitte consulting partnership.
- **Error Page (`404.html`)**: Branded bilingual 404 page redirecting lost traffic back to core services and free consultation.
- **Staging / Test Page (`test.html`)**: Working staging draft for experimenting with new features before pushing to `index.html`.
- **Branding & PWA**: Custom scalable SVG favicon (`favicon.svg`), multi-size PNG favicons (16x16, 32x32), Apple touch icon (`180x180`), Android Chrome icons, root `favicon.ico`, and `site.webmanifest`.
- **SEO & Indexing**: `robots.txt` and `sitemap.xml` with bilingual English/Spanish hreflang tags.
- **Analytics & CRO**: Built-in privacy-focused tracker (`assets/dlm-analytics.js`) + Google Tag (`GTM-MD4ZM8XW`) with admin dashboard (`Ctrl+Shift+A` or `?analytics=view`).

## Automated Deployment
- GitHub Pages is configured to deploy directly from `main` branch root (`/`). Every push automatically builds and updates the live site.
