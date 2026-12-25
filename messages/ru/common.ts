import { common as english } from '../en/common';
import type { MessageShape } from '@/i18n/message-types';

export const common = {
  generatedSessionsProgram: 'Сгенерированные тренировки',
  generatedSession: 'Сгенерированная тренировка',
  metadata: {
    description: 'Дневник силовых тренировок и персональный ИИ-тренер.',
  },
  actions: {
    add: 'Добавить',
    apply: 'Применить',
    back: 'Назад',
    cancel: 'Отмена',
    close: 'Закрыть',
    confirm: 'Подтвердить',
    continue: 'Продолжить',
    create: 'Создать',
    delete: 'Удалить',
    download: 'Скачать',
    edit: 'Изменить',
    finish: 'Завершить',
    generate: 'Сгенерировать',
    import: 'Импортировать',
    loading: 'Загрузка...',
    refresh: 'Обновить',
    remove: 'Убрать',
    resume: 'Продолжить',
    retry: 'Повторить',
    save: 'Сохранить',
    saving: 'Сохранение...',
    start: 'Начать',
    upload: 'Загрузить',
    view: 'Открыть',
  },
  fields: {
    description: 'Описание',
    email: 'Эл. почта',
    name: 'Название',
    notes: 'Заметки',
    password: 'Пароль',
  },
  states: {
    active: 'Активна',
    completed: 'Завершено',
    empty: 'пусто',
    inactive: 'Неактивна',
    no: 'Нет',
    optional: 'Необязательно',
    yes: 'Да',
  },
  counts: {
    exercises:
      '{count, plural, =0 {Нет упражнений} one {# упражнение} few {# упражнения} many {# упражнений} other {# упражнения}}',
    pending:
      '{count, plural, one {# ожидает} few {# ожидают} many {# ожидают} other {# ожидают}}',
    sessions:
      '{count, plural, =0 {Нет тренировок} one {# тренировка} few {# тренировки} many {# тренировок} other {# тренировки}}',
    sets:
      '{count, plural, =0 {Нет подходов} one {# подход} few {# подхода} many {# подходов} other {# подхода}}',
    workouts:
      '{count, plural, =0 {Нет тренировок} one {# тренировка} few {# тренировки} many {# тренировок} other {# тренировки}}',
  },
  days: {
    monday: 'Понедельник',
    tuesday: 'Вторник',
    wednesday: 'Среда',
    thursday: 'Четверг',
    friday: 'Пятница',
    saturday: 'Суббота',
    sunday: 'Воскресенье',
  },
  language: {
    label: 'Язык',
    change: 'Изменить язык',
    description: 'Выберите язык интерфейса GymCoach.',
    english: 'Английский',
    french: 'Французский',
    russian: 'Русский',
    german: 'Немецкий',
    spanish: 'Испанский',
    portuguese: 'Португальский',
    italian: 'Итальянский',
    dutch: 'Нидерландский',
    polish: 'Польский',
    turkish: 'Турецкий',
    chinese: 'Упрощённый китайский',
    japanese: 'Японский',
    error: 'Не удалось сменить язык.',
  },
  units: {
    bpm: '{value} уд/мин',
    incline: 'уклон {value}',
    level: 'уровень {value}',
  },
  theme: {
    dark: 'Тёмная',
    light: 'Светлая',
    system: 'Системная',
    switchToDark: 'Включить тёмную тему',
    switchToLight: 'Включить светлую тему',
  },
  offline: {
    offline: 'Нет сети',
    syncNow: 'Синхронизировать',
    syncing: 'Синхронизация: {count}...',
    pending:
      'Нет сети · {count, plural, one {# ожидает} few {# ожидают} many {# ожидают} other {# ожидают}}',
    // Legacy sets the sync stopped sending for this account (issue #496).
    unsentTitle: 'Подходы, которые не удалось отправить',
    unsentDescription:
      'Подходы, сохранённые на этом устройстве, не удалось отправить ({count}): их тренировка не найдена в вашем аккаунте. Если GymCoach на этом устройстве использует кто-то ещё, они могут принадлежать этому человеку и будут отправлены, когда он войдёт. Удаляйте их, только если они никому не нужны.',
    unsentKeep: 'Оставить',
    unsentDiscard: 'Удалить',
    unsentDiscardError: 'Не удалось удалить подходы. Попробуйте ещё раз.',
  },
  errors: {
    generic: 'Что-то пошло не так. Попробуйте ещё раз.',
  },
  // A failed AI provider call, by class (issue #571). {variable} is the name
  // of an environment variable, never its value.
  aiErrors: {
    invalidKey:
      'Провайдер ИИ отклонил API-ключ. Проверьте {variable} в файле .env и перезапустите приложение.',
    quota:
      'Провайдер ИИ отклонил запрос: достигнут лимит запросов или закончились средства. Подождите немного и повторите попытку либо проверьте баланс аккаунта у провайдера.',
    model:
      'Провайдер ИИ отклонил запрос. Проверьте название модели в {variable} или выберите другую модель.',
    invalidOutput:
      'Модель ИИ ответила, но ответ не удалось использовать (некорректный JSON или значения вне допустимых диапазонов). Повторите попытку или выберите более мощную модель.',
    outage: 'Провайдер ИИ сейчас недоступен. Повторите попытку позже.',
    timeout: 'Провайдер ИИ не ответил вовремя. Повторите попытку.',
    timeoutWithVariable:
      'Провайдер ИИ не ответил вовремя. Повторите попытку; медленной модели может понадобиться больше времени: увеличьте {variable} (миллисекунды).',
    timeoutUpstream:
      'Шлюз или прокси перед моделью ИИ перестал ждать ответа. Повторите попытку или увеличьте тайм-аут этого шлюза или сервера модели.',
    connection:
      'Не удалось связаться с провайдером ИИ. Проверьте, что сервер модели запущен и его адрес доступен из приложения.',
    truncated:
      'Ответ ИИ был обрезан: у модели закончились выходные токены. Увеличьте {variable} или повторите попытку.',
    notConfigured:
      'Провайдер ИИ настроен неправильно. Проверьте {variable} в файле .env и перезапустите приложение.',
    unknown:
      'Запрос к ИИ не выполнен. Повторите попытку; если ошибка повторяется, проверьте журнал сервера.',
    detailStatus: 'Статус провайдера: HTTP {status}.',
    detailField: 'Некорректное поле: {field} (правило: {rule}).',
    detailRule: 'Правило: {rule}.',
  },
} satisfies MessageShape<typeof english>;
