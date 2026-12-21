// Lirr : taille du texte dans les livres dont le CSS fixe des tailles absolues.
//
// Le réglage « taille du texte » s'applique à <body> : seuls les textes sans taille propre, ou
// en em et %, en héritent. Un paragraphe en `font-size: medium`, `12pt` ou `1rem` l'ignore. Ces
// tailles sont donc multipliées par une variable que le réglage pilote : les proportions voulues
// par l'éditeur (titres, notes, exergues) sont gardées, et à 100 % rien ne change.

const VAR = '--lirr-text-scale'

/** Valeurs des mots clés pour une taille par défaut de 16 px, comme dans les navigateurs. */
const KEYWORDS = {
    'xx-small': 9, 'x-small': 10, 'small': 13, 'medium': 16,
    'large': 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48,
}
const LENGTH = String.raw`(?<![\w.#-])(?:\d*\.)?\d+(?:px|pt|pc|cm|mm|in|q|rem|vw|vh)(?![-\w%])`
const KEYWORD = String.raw`(?<![-\w])(?:xxx-large|xx-large|x-large|large|medium|small|x-small|xx-small)(?![-\w])`

const scaled = size => `calc(${KEYWORDS[size.toLowerCase()]
    ? KEYWORDS[size.toLowerCase()] + 'px' : size} * var(${VAR}, 1))`

const lengths = new RegExp(LENGTH, 'gi')
const sizes = new RegExp(`${LENGTH}|${KEYWORD}`, 'gi')
// raccourci `font` : la première taille, et l'interligne qui la suit éventuellement
const shorthand = new RegExp(`(${LENGTH}|${KEYWORD})(\\s*/\\s*)?(${LENGTH})?`, 'i')

/** Rend proportionnelles au réglage les tailles absolues d'une feuille de style. */
export const scaleCSS = css => css.replace(
    /(?<![-\w])(font-size|line-height|font)(\s*:\s*)([^;{}]+)/gi,
    (all, prop, colon, value) => {
        if (value.includes(VAR)) return all
        const name = prop.toLowerCase()
        const result = name === 'font-size' ? value.replace(sizes, scaled)
            // un interligne absolu doit suivre, sinon les lignes agrandies se chevauchent
            : name === 'line-height' ? value.replace(lengths, scaled)
            : value.replace(shorthand, (_, size, slash = '', line) =>
                scaled(size) + slash + (line ? scaled(line) : ''))
        return prop + colon + result
    })

/** Idem pour une page : balises <style> et attributs style, sans toucher au texte du livre. */
export const scaleHTML = html => html
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
        (_, open, css, close) => open + scaleCSS(css) + close)
    .replace(/<[a-z][^<>]*?\sstyle\s*=\s*(?:"[^"]*"|'[^']*')/gi,
        tag => tag.replace(/(\sstyle\s*=\s*)("[^"]*"|'[^']*')$/i,
            (_, attr, css) => attr + scaleCSS(css)))

/**
 * Règles qui appliquent le réglage (en %). La variable est posée sur <body> et non sur <html> :
 * une taille fixée par le livre sur <html> serait sinon agrandie deux fois. Les dessins SVG
 * gardent leur échelle, leurs légendes étant placées au pixel près.
 */
export const textScaleRules = percent => `body { font-size: ${percent}% !important; ${VAR}: ${percent / 100}; }
svg { ${VAR}: 1; }`
