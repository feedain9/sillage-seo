// Exécutée dans la page. Rend le texte affiché, sans les options repliées d’une liste, puis les champs.
export function screenText() {
  let text = document.body.innerText
  const fields = []
  for (const e of document.querySelectorAll('input, select, textarea')) {
    if (!e.checkVisibility({ visibilityProperty: true })) continue
    const name = e.ariaLabel || e.labels?.[0]?.innerText || e.placeholder || e.localName
    const choice = e.localName === 'select' ? (e.selectedOptions[0]?.label ?? '') : undefined
    if (choice !== undefined && e.innerText) text = text.replace(e.innerText, () => choice)
    const box = e.type === 'checkbox' || e.type === 'radio'
    const value = box ? (e.checked ? 'oui' : 'non') : (choice ?? e.value)
    fields.push(`${name.replace(/\s+/g, ' ').trim()} = ${value}${e.disabled ? ' (inactif)' : ''}`)
  }
  return (fields.join('\n') + '\n' + text).slice(0, 60_000)
}

// Exécutée dans la page avant Sillage. Ce qu’il copie reste ici, et non dans le presse-papiers de la
// personne devant ce Mac.
export function clipboard() {
  window.sillageCopies = []
  navigator.clipboard.writeText = async (text) => void window.sillageCopies.push(text)
}

// Exécutée dans la page. Rend les blocs dont le contenu dépasse en largeur, sans points de suspension.
export function overflowing() {
  const found = []
  for (const e of document.querySelectorAll('html, body, body :not(input, textarea, select)')) {
    if (e.scrollWidth <= e.clientWidth + 1 || !e.clientWidth) continue
    if (!e.checkVisibility({ visibilityProperty: true })) continue
    const { overflowX, textOverflow } = getComputedStyle(e)
    if (textOverflow === 'ellipsis' || (overflowX === 'visible' && e.localName !== 'html')) continue
    // Un tableau ou du code dans une réponse défile exprès.
    if (e.matches('.mdTable, .mdBlock pre')) continue
    found.push(`${[e.localName, ...e.classList].join('.')} · ${e.scrollWidth} px dans ${e.clientWidth}`)
  }
  return found
}
