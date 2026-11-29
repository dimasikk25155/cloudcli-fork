/**
 * Слой фона. Обычно — весь экран (`fixed`). С `contained` — ровно колонка
 * хозяина (`absolute`, под её содержимым): на компьютере фон вписан в углы
 * области чата, левая панель стоит на материале темы и не просвечивает, а
 * при перетаскивании края панели картинка тянется вместе с колонкой
 * (`cover` пересчитывается сам, без JS). 29.11, просьба Димы.
 */
export function backgroundLayerClass(contained: boolean): string {
  return contained
    ? 'pointer-events-none absolute inset-0 -z-10 overflow-hidden'
    : 'pointer-events-none fixed inset-0 z-0 overflow-hidden';
}
