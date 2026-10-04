// Небольшой список публичных суффиксов для unit-тестов: по одному примеру каждого вида правил.
import { prepareSuffixList, type SuffixListFile } from '../../../src/shared/psl.ts';

export const TEST_PSL_FILE: SuffixListFile = {
  rules: ['co.uk', 'com.tr', 'github.io', 'pages.dev', 'pp.ua', 's3.amazonaws.com'],
  // «*.ck», «*.kawasaki.jp»: любая метка под ними — тоже суффикс.
  wildcards: ['ck', 'kawasaki.jp'],
  // «!www.ck», «!city.kawasaki.jp»: исключения из шаблонов — это сайты.
  exceptions: ['city.kawasaki.jp', 'www.ck'],
};

export const TEST_PSL = prepareSuffixList(TEST_PSL_FILE);
