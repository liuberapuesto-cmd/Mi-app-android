// Copia la app web a la carpeta www/ que Capacitor empaqueta en Android.
// Uso:  node build-www.js   (luego  npx cap sync android)
const fs = require('fs');
const path = require('path');

const www = path.join(__dirname, 'www');
const sources = ['index.html', 'js', 'css', 'icons', 'sw.js', 'manifest.webmanifest'];

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

// Limpia www/ (pero conserva nada; es generado)
fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(www, { recursive: true });

for (const s of sources) {
  const src = path.join(__dirname, s);
  if (fs.existsSync(src)) {
    const stat = fs.statSync(src);
    if (stat.isDirectory()) copyDir(src, path.join(www, s));
    else fs.copyFileSync(src, path.join(www, path.basename(s)));
  }
}

console.log('✅ www/ generado. Siguiente paso: npx cap sync android');
