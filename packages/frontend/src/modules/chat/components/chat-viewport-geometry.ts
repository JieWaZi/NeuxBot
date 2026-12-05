/** 时间线顶层块按纵向排列，阅读和翻页只需从跨过视口顶部的块开始。 */
export function firstChatBlockBelow(viewport: HTMLElement, top: number) {
  const column =
    viewport.querySelector("[data-chat-message-column]") ?? viewport;
  const blocks = column.children;
  let low = 0;
  let high = blocks.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const block = blocks.item(middle);
    if (block && block.getBoundingClientRect().bottom <= top) low = middle + 1;
    else high = middle;
  }
  return blocks.item(low);
}
