/**
 * A citation author written as a link to their page, `[[森博嗣]]`,
 * `[[people/森博嗣|森 博嗣]]`, is published as the name: the alias, else the
 * linked note's name. Only text the public note itself holds is used.
 */
export function citationAuthorName(value: string): string {
  const link = /^\s*\[\[([^\]\r\n]+)\]\]\s*$/.exec(value);
  if (!link) return value;
  const [target, ...alias] = link[1].split('|');
  if (alias.length) return alias.join('|').trim();
  return target.split('#')[0].split('/').pop()!.replace(/\.md$/i, '').trim();
}

