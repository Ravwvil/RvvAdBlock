// Список публичных суффиксов из пакета (psl.json, формат — src/shared/psl.ts). Загружается лениво:
// он нужен только там, где сверяются entity («site.*») и «свой/чужой» сайт.
import { prepareSuffixList, PSL_PATH, type SuffixList } from '../shared/psl.ts';
import { packageFiles } from './package-files.ts';

const load = packageFiles(prepareSuffixList);

export const loadSuffixList = (): Promise<SuffixList> => load(PSL_PATH);
