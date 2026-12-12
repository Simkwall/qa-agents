# QA agents pipeline (Gemini CLI)

Каркас пайплайна: написание автотестов, независимое ревью, перевод Java + Playwright → Kotlin / TypeScript.
Запускать в WSL2 (Ubuntu) или Linux. Нужны Node 20+, Gemini CLI, `gh`, JDK и Gradle для Java/Kotlin, Node для TS.

## Структура

```
GEMINI.md                       роутер: правила маршрутизации и ограничения
.gemini/agents/                 test-writer, test-reviewer (read-only), test-converter
.gemini/skills/                 write-autotest, review-autotest, convert-java-to-kotlin, convert-java-to-ts
.gemini/commands/               /write-test, /review-test, /convert-test
.gemini/settings.json           MCP (Playwright). Allure и YouTrack: см. config/mcp.optional.example.json
config/pipeline.config.json     пути репозиториев, раскладка файлов, команды сборки/тестов, лимиты
prompts/                        шаблоны промптов оркестратора (convert, fix, review)
scripts/orchestrator.mjs        массовая конвертация с манифестом и возобновлением
manifest/<target>.json          состояние каждого файла (в git не попадает)
```

## Быстрый старт

1. Скопируй `.env.example` в `.env`, заполни. `gh auth login`.
2. В `config/pipeline.config.json` укажи пути `source.root`, `targets.*.root`, регулярки `source.groups`, раскладку `layout` и команды `verify`.
3. Убедись, что Gemini CLI видит всё: `gemini`, затем `/agents`, `/skills list`, `/mcp`. Имена инструментов в `.gemini/agents/test-reviewer.md` (`tools`) зависят от версии CLI; если агент не загрузился, сверь имена по документации.
4. Заполни таблицы «Проекто-специфичные соответствия» в skills конвертации (базовые классы, кастомные ожидания, Allure-аннотации). Делай это на пилоте, вручную.

## Массовая конвертация

```bash
node scripts/orchestrator.mjs init   --target kotlin                  # собрать манифест (страницы раньше тестов)
node scripts/orchestrator.mjs run    --target kotlin --dry-run --limit 1   # посмотреть промпт и команды, ничего не меняя
node scripts/orchestrator.mjs run    --target kotlin --filter projectA --limit 10
node scripts/orchestrator.mjs status --target kotlin
node scripts/orchestrator.mjs reset  --target kotlin --status needs_human   # вернуть упавшие в очередь
node scripts/orchestrator.mjs pr     --target kotlin [--push]       # ветка agents/convert/..., коммит, PR через gh
```

Жизненный цикл файла: `todo → converted → verified → done`, любой шаг может уйти в `needs_human`.
1. `convert`: Gemini пишет целевой файл (режим `auto_edit`, без shell).
2. `verify`: для тестов сначала базовый прогон Java-оригинала, затем компиляция и прогон результата. Ошибки возвращаются агенту (`fix`) до `maxAttempts`.
3. `review`: отдельный процесс `gemini -p` с `review-autotest`, без контекста написания. Замечания уровня `blocker`/`major` отправляют файл на исправление.

Можно запускать по стадиям: `--stage convert|verify|review`.

## Что проверено, а что нет

Проверено на песочнице с подменённым `gemini`: init, dry-run, полный цикл (ошибка компиляции → исправление → ревью с замечаниями → исправление → approve), коммит в отдельную ветку.
Не проверено: реальный Gemini CLI (флаги `--approval-mode`, `--include-directories`, `--output-format json`, формат субагентов и skills зависят от версии), реальные Gradle/Playwright-команды, push и PR.

## Безопасность

Секреты только в `.env` и переменных окружения. Пайплайн пушит только в новые ветки, `main`/`master` защищены. Режим `--yolo` не использовать. Прогоняй Java-эталон и сконвертированные наборы последовательно, не одновременно, чтобы тесты не конфликтовали по данным стенда.

## Дальше

Пилот на одном небольшом проекте → общий слой вручную → правила в skills → масштабирование → роутер и команды → голос (Whisper + хоткей, вызов `gemini -p`).

## License

MIT — see [LICENSE](LICENSE).
