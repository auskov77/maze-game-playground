# Результаты тестирования

## ENV-05.OPT

Целевой прогон `npm.cmd run test:e2e -- tests/e2e/smoke.spec.js tests/e2e/enemies.spec.js` завершился с кодом 0.

| Набор | PASS | FAIL | SKIP | Flaky |
|---|---:|---:|---:|---:|
| Smoke | 16 | 0 | 0 | 0 |
| ENS | 39 | 0 | 0 | 0 |
| Всего | 55 | 0 | 0 | 0 |

Время Playwright — 45,7 с, полное время npm — 46,5 с. HTML-отчёт создан в `playwright-report/index.html`. Сгенерированный лицензионный API-отчёт восстановлен побайтно.

Полная регрессия, ENV-05.06 и сетевой набор Freesound на этом этапе не запускались.
