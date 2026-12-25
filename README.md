# unbury

A simple, client-side loan payoff calculator and visualizer inspired by unbury.me. No backend, no tracking, and no build step required.

## Features

- Add, edit, and remove multiple loans (balance, minimum payment, APR)
- Adjust your total monthly payment and see extra payment rollover in real time
- Compare **Avalanche** (highest APR first) vs. **Snowball** (lowest balance first) vs. **Minimums only**
- Interactive stacked balance and cumulative interest charts with hover/touch inspection
- Cost breakdown donut chart, payoff order timeline, and yearly/monthly schedule
- CSV export, print-friendly stylesheet, and automatic `localStorage` persistence

## Hosting

Since it is pure static HTML, CSS, and JavaScript, you can publish the folder directly on:

- **GitHub Pages** — push to a repo and enable Pages from the root branch
- **Cloudflare Pages** or **Netlify** — drag and drop this directory (no build command)
- **Local preview** — open `index.html` in any browser
