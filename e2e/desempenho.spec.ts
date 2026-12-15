import {
  test,
  expect,
  abrirEstante,
  importarEFechar,
  abrirLivro,
  mostrarHud,
  esperarLeitor,
  estado,
  lerIndexedDB,
} from './helpers';

function percentil(valores: number[], p: number): number {
  const ordenados = valores.slice().sort((a, b) => a - b);
  return ordenados[Math.min(ordenados.length - 1, Math.ceil((p / 100) * ordenados.length) - 1)];
}

test.describe('Desempenho', () => {
  test('abrir o TXT de 300 mil caracteres e virar 50 páginas', async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await abrirEstante(page);
    await importarEFechar(page, ['longo.txt']);

    // Deixa a leitura no meio de um capítulo longo (~100 mil caracteres) e volta à estante.
    await abrirLivro(page, 'O Grande Livro de Teste');
    await mostrarHud(page);
    await page.getByRole('button', { name: 'Sumário e marcadores' }).click();
    await page.locator('.reader-toc-item', { hasText: 'Capítulo 2' }).click();
    await expect(page.locator('.reader-sheet-overlay.is-open')).toHaveCount(0);
    await esperarLeitor(page);
    const { total: totalCap2 } = await estado(page);
    // Avança para o meio do capítulo preservando folga para 50 viradas síncronas dentro dele
    // (métricas de fonte variam entre sistemas, como no tablet no Ubuntu do CI).
    const avancoInicial = Math.min(30, Math.max(1, totalCap2 - 51));
    for (let i = 0; i < avancoInicial; i++) await page.keyboard.press('ArrowRight');
    const [id] = await lerIndexedDB<string[]>(page, 'meta');
    const alvo = await estado(page);
    await expect
      .poll(async () => {
        const m = await lerIndexedDB<{ position: { chapter: number; block: number }; percent: number }>(page, 'meta', id);
        return m.position.chapter >= 1 && m.percent === alvo.percentual;
      })
      .toBe(true);
    await mostrarHud(page);
    await page.getByRole('button', { name: 'Voltar à biblioteca' }).click();
    await expect(page.locator('.lib-page')).toBeVisible();

    // Tempo do toque no cartão até a primeira página com texto visível (medido dentro da página).
    const abrirMs = await page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const card = document.querySelector<HTMLElement>('.lib-card')!;
          const t0 = performance.now();
          const timeout = setTimeout(() => reject(new Error('leitor não abriu')), 20_000);
          const verificar = () => {
            const st = document.querySelector('.reader-status-page')?.textContent ?? '';
            const p = document.querySelector('.reader-columns p');
            if (/Pág\. \d+ de (\d{2,})/.test(st) && p && p.getBoundingClientRect().width > 0 && (document.querySelector('.reader-columns')?.textContent?.length ?? 0) > 50_000) {
              requestAnimationFrame(() => {
                clearTimeout(timeout);
                resolve(performance.now() - t0);
              });
              return true;
            }
            return false;
          };
          const obs = new MutationObserver(() => {
            if (verificar()) obs.disconnect();
          });
          obs.observe(document.body, { childList: true, subtree: true, characterData: true });
          card.click();
        }),
    );

    // 50 viradas seguidas dentro do capítulo: cada uma medida do keydown até o quadro seguinte pintado.
    const tempos = await page.evaluate(async () => {
      const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
      const lerPagina = () => {
        const txt = document.querySelector('.reader-status-page')?.textContent ?? '';
        const m = txt.match(/Pág\. (\d+) de (\d+)/);
        return { txt, atual: m ? Number(m[1]) : 0, total: m ? Number(m[2]) : 0 };
      };
      const out: number[] = [];
      await raf();
      let direcao: 'ArrowRight' | 'ArrowLeft' = 'ArrowRight';
      for (let i = 0; i < 50; i++) {
        const antes = lerPagina();
        if (direcao === 'ArrowRight' && antes.total > 1 && antes.atual >= antes.total) direcao = 'ArrowLeft';
        else if (direcao === 'ArrowLeft' && antes.atual <= 1) direcao = 'ArrowRight';
        const t = performance.now();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: direcao, bubbles: true, cancelable: true }));
        void document.querySelector<HTMLElement>('.reader-columns')!.getBoundingClientRect(); // força o layout
        await raf();
        out.push(performance.now() - t);
        if ((document.querySelector('.reader-status-page')?.textContent ?? '') === antes.txt) {
          throw new Error(`a página não mudou na virada ${i} (${antes.txt}, ${direcao})`);
        }
      }
      return out;
    });
    const media = tempos.reduce((a, b) => a + b, 0) / tempos.length;
    const p95 = percentil(tempos, 95);
    const max = Math.max(...tempos);
    const resumo = `abrir ${abrirMs.toFixed(0)} ms; virar 50 páginas: média ${media.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, máx ${max.toFixed(1)} ms`;
    console.log(`[${info.project.name}] ${resumo}`);
    info.annotations.push({ type: 'desempenho', description: resumo });
    // Limites tolerantes à execução paralela de 4 workers, mas ainda pegam travamentos/regressões reais.
    expect(abrirMs, `abrir (${resumo})`).toBeLessThan(2500);
    expect(media, `média por página (${resumo})`).toBeLessThan(80);
    expect(p95, `p95 por página (${resumo})`).toBeLessThan(150);
    expect(max, `pico máximo por página (${resumo})`).toBeLessThan(500);
  });
});
