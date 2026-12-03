# Подключение личного кабинета LINGO AI

## Что уже подготовлено в проекте
- Публичный переводчик не требует входа.
- Форма входа использует Supabase Auth через `signInWithPassword`.
- Публичная функция `auth-config` отдаёт только Supabase URL и anon key. Это публичные клиентские значения, не секреты.
- Файл `supabase/schema.sql` создаёт таблицы заметок и перевозок с Row Level Security: пользователь может читать и менять только строки со своим `user_id`.
- Публичной регистрации в интерфейсе нет.

## Что нужно сделать один раз
1. Создать проект Supabase на бесплатном плане.
2. В Supabase открыть Project Settings → API и скопировать Project URL и anon/public key.
3. В Netlify → Project configuration → Environment variables добавить:
   - `SUPABASE_URL` = Project URL
   - `SUPABASE_ANON_KEY` = anon/public key
4. В Supabase → SQL Editor выполнить весь файл `supabase/schema.sql`.
5. В Supabase → Authentication → Providers оставить Email включённым.
6. В Authentication → Users создать пользователя вручную (свой email и пароль). Не включать публичную регистрацию.
7. В Netlify запустить новый deploy после добавления переменных.
8. Проверить `/.netlify/functions/auth-config`: поле `configured` должно быть `true`.

## Безопасность — не пропускать
- Никогда не добавлять `service_role` key в Netlify frontend config, HTML, JS или GitHub.
- В браузере разрешён только anon/public key. Защиту данных обеспечивает RLS в базе.
- Не включать публичную регистрацию, пока не появится отдельная система приглашений и контроля доступа.
- Не хранить документы в открытом публичном каталоге. Для них позже создадим приватный Supabase Storage bucket с политиками доступа.
- Переводчик остаётся публичным и использует общую квоту Gemini. Текущий лимитер Netlify — базовый, не полноценная защита от злоупотреблений.

## Ограничение текущего этапа
Авторизация подготовлена, но не станет рабочей, пока не будут добавлены Supabase URL и anon key и создан пользователь. Таблицы notes и shipments уже описаны в SQL, но сами экраны работы с ними будут реализованы отдельным следующим этапом.
