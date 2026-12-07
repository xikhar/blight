// Bone alias resolution: logical names (config.bones) -> nodes in the loaded rig.

export function normalizeName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/^(mixamorig\d*|def|bip0*1|armature)/, '');
}

export function createBoneResolver(model, aliases) {
  const byName = new Map();
  model.traverse((o) => {
    const k = normalizeName(o.name);
    if (k && (!byName.has(k) || (o.isBone && !byName.get(k).isBone))) byName.set(k, o);
  });
  const cache = new Map();
  const missing = new Set();
  function resolve(alias) {
    if (!alias) return null;
    if (cache.has(alias)) return cache.get(alias);
    const candidates = aliases[alias] || [alias];
    let found = null;
    for (const c of candidates) {
      found = byName.get(normalizeName(c));
      if (found) break;
    }
    if (!found) missing.add(alias);
    cache.set(alias, found || null);
    return found || null;
  }
  resolve.missing = missing;
  resolve.table = () => Object.fromEntries(Object.keys(aliases).map((a) => [a, resolve(a)?.name ?? null]));
  return resolve;
}
