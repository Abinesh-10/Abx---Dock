// Copies fonts and icons from node_modules into web/vendor so the app works fully offline.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = (...p) => path.join(root, 'node_modules', ...p);
const out = (...p) => path.join(root, 'web', 'vendor', ...p);

const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };

copy(nm('@fontsource-variable', 'geist', 'files', 'geist-latin-wght-normal.woff2'), out('fonts', 'geist.woff2'));
copy(nm('@fontsource-variable', 'geist-mono', 'files', 'geist-mono-latin-wght-normal.woff2'), out('fonts', 'geist-mono.woff2'));
// Standby clock faces
copy(nm('@fontsource-variable', 'nunito', 'files', 'nunito-latin-wght-normal.woff2'), out('fonts', 'nunito.woff2'));
copy(nm('@fontsource-variable', 'outfit', 'files', 'outfit-latin-wght-normal.woff2'), out('fonts', 'outfit.woff2'));
// Inter with its optical-size axis: at large sizes it becomes Inter Display (the closest open relative of SF Pro)
copy(nm('@fontsource-variable', 'inter', 'files', 'inter-latin-opsz-normal.woff2'), out('fonts', 'inter-opsz.woff2'));
// Lyrics in Tamil script
copy(nm('@fontsource-variable', 'noto-sans-tamil', 'files', 'noto-sans-tamil-tamil-wght-normal.woff2'), out('fonts', 'noto-sans-tamil.woff2'));

for (const [w, file] of [['regular', 'Phosphor'], ['fill', 'Phosphor-Fill']]) {
  copy(nm('@phosphor-icons', 'web', 'src', w, `${file}.woff2`), out('ph', w, `${file}.woff2`));
  // Keep only the woff2 source; every target browser supports it.
  const css = fs.readFileSync(nm('@phosphor-icons', 'web', 'src', w, 'style.css'), 'utf8')
    .replace(/src:[\s\S]*?;/, `src: url("./${file}.woff2") format("woff2");`);
  fs.writeFileSync(out('ph', w, 'style.css'), css);
}
console.log('vendored fonts and icons into web/vendor');
