// Keep folding in step with archive_card_search_text in the catalog migration.
export function foldCardName(value: string) {
  return value.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export function cardNameContains(query: string) {
  return { searchName: { contains: foldCardName(query).replace(/[\\%_]/g, "\\$&") } };
}
