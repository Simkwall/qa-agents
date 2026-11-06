---
name: convert-java-to-ts
description: Перевод Page Object и тестов с Java + Playwright на TypeScript + Playwright Test. Семантическое переписывание: фикстуры, async/await, expect с автоожиданием, Allure через allure-playwright.
---

# Java → TypeScript (Playwright Test)

Это не построчный перенос: другой раннер и модель жизненного цикла. Поведение и проверки сохраняются, форма идиоматичная для Playwright Test.

## Структура

- Тест: `LoginTest.java` → `tests/.../login.spec.ts` (см. раскладку в `config/pipeline.config.json`). Page Object: `LoginPage.java` → `pages/LoginPage.ts`.
- Базовые классы и сетап → фикстуры через `test.extend<...>()`. Не воспроизводи наследование от базового теста.
- `@BeforeEach`/`@AfterEach` → `test.beforeEach`/`test.afterEach` или фикстуры. `@BeforeAll`/`@AfterAll` → `test.beforeAll`/`test.afterAll` (учти, что они выполняются на воркер).
- `@Test` → `test('<то же имя>', async ({ page }) => { ... })`. Группы классов → `test.describe`.
- `@ParameterizedTest` → цикл по данным, генерирующий отдельные `test(...)` с теми же именами/параметрами.
- `@Tag("x")` → `test('...', { tag: '@x' }, ...)`. `@Disabled` → `test.skip`.

## Соответствие API

| Java | TypeScript |
|---|---|
| `page.navigate(url)` | `await page.goto(url)` |
| `assertThat(loc).isVisible()` | `await expect(loc).toBeVisible()` |
| `assertThat(loc).hasText("x")` | `await expect(loc).toHaveText('x')` |
| `assertThat(page).hasURL(...)` | `await expect(page).toHaveURL(...)` |
| `page.getByRole(AriaRole.BUTTON, new Page.GetByRoleOptions().setName("X"))` | `page.getByRole('button', { name: 'X' })` |
| `locator.fill("x")`, `click()` | `await locator.fill('x')`, `await locator.click()` |
| `page.waitForURL(...)`, `waitForResponse` | `await page.waitForURL(...)`, `await page.waitForResponse(...)` |
| `APIRequestContext` / `APIResponse` | фикстура `request`; `response.ok()`, `await response.json()` |
| `Thread.sleep`, жёсткие паузы | не переносить: заменить на ожидание условия (`expect`, `waitFor`) |

Каждый вызов Playwright асинхронный: `await` обязателен. Page Object: `constructor(private readonly page: Page)`, методы `async`, локаторы как `readonly` поля.

## Allure

Через `allure-playwright` и `allure-js-commons` (`import * as allure from 'allure-js-commons'`): `allure.allureId`, `allure.epic`, `allure.feature`, `allure.story`, `allure.owner`, `allure.severity`, `allure.tag`, `allure.link`, `allure.step`. `@Step` на методах Page Object → `await allure.step('...', async () => {...})` или `test.step`. Все метки и ID сохраняются с теми же значениями.

## Проекто-специфичные соответствия (заполнить на пилоте)

| Java | TypeScript | Комментарий |
|---|---|---|
| (свой базовый класс) | фикстура ... | |
| (кастомные ожидания) | `expect.poll` / `expect(...)` / matcher ... | сохранять семантику или заменять на автоожидание, решение зафиксировать здесь |
| (кастомные Allure-аннотации) | хелпер ... | |

## Чего не делать

- Не ослаблять и не терять проверки. Количество тестов и имена те же.
- Не добавлять `waitForTimeout`.
- Не создавать недостающие зависимости. Перечисли их в `missing`.
