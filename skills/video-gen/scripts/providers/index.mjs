// 适配器登记表：family × provider。新增一家，在这里登记即可。
import gwSeedance from './gateway/seedance.mjs';
import gwMinimax from './gateway/minimax-h3.mjs';
import gwKling from './gateway/kling.mjs';
import gwWan from './gateway/wan.mjs';
import ofSeedance from './official/seedance.mjs';
import ofMinimax from './official/minimax-h3.mjs';
import ofKling from './official/kling.mjs';
import ofWan from './official/wan.mjs';

export const FAMILIES = ['minimax', 'seedance', 'kling', 'wan'];
export const PROVIDERS = ['gateway', 'official'];

const TABLE = {
  gateway: { seedance: gwSeedance, minimax: gwMinimax, kling: gwKling, wan: gwWan },
  official: { seedance: ofSeedance, minimax: ofMinimax, kling: ofKling, wan: ofWan },
};

export function adapter(family, provider) {
  const a = TABLE[provider]?.[family];
  if (!a) throw new Error(`没有 ${provider} / ${family} 的适配器（family：${FAMILIES.join(' / ')}；provider：${PROVIDERS.join(' / ')}）`);
  return a;
}

export function allAdapters() {
  return PROVIDERS.flatMap((p) => FAMILIES.map((f) => TABLE[p][f]));
}
