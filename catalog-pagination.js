function catalogPagination(selector, moreId, lessId, toolsId) {
  const initial = 8;
  const more = document.getElementById(moreId);
  const less = document.getElementById(lessId);
  const controls = document.getElementById(toolsId);
  let limit = initial;

  function update() {
    const cards = [...document.querySelectorAll(selector)];
    if (cards.length <= initial) limit = initial;
    cards.forEach((card, index) => { card.hidden = index >= limit; });
    controls.hidden = cards.length <= initial;
    more.hidden = cards.length <= limit;
    less.hidden = limit === initial;
  }

  more.addEventListener('click', () => {
    const firstNewCard = document.querySelectorAll(selector)[limit];
    limit += limit === initial ? 2 : 4;
    update();
    if (more.hidden) less.focus({ preventScroll: true });
    if (firstNewCard && firstNewCard.getBoundingClientRect().top > innerHeight) {
      firstNewCard.scrollIntoView({ block: 'center' });
    }
  });
  less.addEventListener('click', () => {
    limit = initial;
    update();
    more.focus({ preventScroll: true });
    if (controls.getBoundingClientRect().top < 0) controls.scrollIntoView({ block: 'center' });
  });
  return update;
}
