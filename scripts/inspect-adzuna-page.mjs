const url =
  process.argv[2] ||
  "https://www.adzuna.com/search?q=Director%2C%20Portfolio%20Strategy%20%26%20Market%20Insights&w=Summit%2C%20NJ";
const id = process.argv[3] || "5723045405";

const html = await fetch(url, {
  headers: {
    "user-agent": "Mozilla/5.0",
    accept: "text/html"
  }
}).then((response) => response.text());

const idx = html.indexOf(id);
console.log(JSON.stringify({ url, id, idx, length: html.length }));
if (idx >= 0) {
  console.log(html.slice(Math.max(0, idx - 2000), idx + 6000).replace(/\s+/g, " "));
}

const scripts = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map(
  (match) => match[1]
);
console.log(`jsonld scripts: ${scripts.length}`);
for (const script of scripts) {
  console.log(script.slice(0, 5000).replace(/\s+/g, " "));
}
