import { settings as english } from '../en/settings';
import type { MessageShape } from '@/i18n/message-types';

export const settings = {
  title: 'Configurações',
  account: 'Conta',
  appearance: 'Aparência',
  session: 'Sessão',
  deviceOnly: 'Estas preferências são salvas apenas neste dispositivo.',
  vibration: 'Vibração',
  vibrationDescription: 'Ao registrar uma série e no fim do cronômetro.',
  timerSound: 'Bipe no fim do cronômetro',
  timerSoundDescription: 'Toca um bipe curto de 880 Hz no fim do descanso.',
  restFlash: 'Piscar a tela quando o descanso acabar',
  restFlashDescription:
    'A tela pisca no fim do descanso, útil em uma academia barulhenta. Com a redução de movimento ativada, a tela muda de cor sem piscar.',
  readiness: 'Deixar a prontidão e a dor muscular ajustarem minhas cargas sugeridas',
  readinessDescription:
    'Quando ativado, um registro de prontidão recente pode manter ou reduzir a carga sugerida. Quando desativado, as sugestões seguem apenas a progressão programada.',
  plateCalculator: 'Calculadora de anilhas',
  plateCalculatorDescription:
    'Peso da barra e anilhas disponíveis por lado, usados pela calculadora de anilhas durante o treino quando nenhuma academia salva está ativa. Defina os valores na unidade em que você treina.',
  equipment: 'Equipamento ({unit})',
  barWeight: 'Peso da barra ({unit})',
  platesPerSide: 'Anilhas por lado ({unit})',
  platesPlaceholder: 'ex.: 25, 20, 15, 10, 5, 2,5, 1,25',
  platesHint: 'Separe as anilhas com vírgula e espaço.',
  gyms: {
    separateBarbellInventory: "Inventários de anilhas separados",
    largeBarbell: "Diâmetro grande",
    smallBarbell: "Diâmetro pequeno",
    plateWeight: "Peso da anilha (kg)",
    plateQuantity: "Total de anilhas",
    addPlate: "Adicionar anilha",
    removePlate: "Remover anilha",
    invalidBarbellInventory: "Introduza pelo menos uma barra e pesos de anilha válidos.",
    barbellInventoryDescription: "Indique o número total de anilhas. Deixe em branco se não souber. A lista partilhada é mantida.",
    title: 'Academias e equipamentos',
    description:
      'Salve várias academias. As sugestões de carga usam o inventário fixado na sessão de treino.',
    savedGyms: 'Academias salvas',
    newGym: 'Adicionar academia',
    active: 'ativa',
    name: 'Nome da academia',
    namePlaceholder: 'ex.: Academia de casa',
    dumbbells: 'Halteres (kg)',
    plates: 'Anilhas disponíveis (kg, por lado)',
    bars: 'Pesos de barra (kg)',
    exerciseAvailability: 'Exercícios e máquinas',
    exerciseAvailabilityDescription:
      'Marque os equipamentos que faltam. Para máquinas e polias, você pode informar cada peso selecionável da torre.',
    searchExercises: 'Buscar exercícios',
    available: 'Disponível',
    machineWeights: 'Pesos selecionáveis (kg)',
    makeActive: 'Usar esta academia',
    saved: 'Academia salva.',
    saveError: 'Não foi possível salvar a academia.',
    activated: 'Academia ativa alterada.',
    activateError: 'Não foi possível alterar a academia ativa.',
    deleted: 'Academia excluída.',
    deleteError: 'Não foi possível excluir a academia.',
    deleteTitle: 'Excluir esta academia?',
    deleteDescription:
      '{name} será removida. As sessões existentes mantêm seu histórico de treino.',
  },
  profile: {
    title: 'Perfil',
    description:
      'Seu perfil personaliza o coach com IA. O peso corporal também é usado para calcular a tonelagem efetiva dos exercícios com peso corporal; alterá-lo recalcula o histórico.',
    displayName: 'Nome de exibição',
    namePlaceholder: 'Seu nome',
    bodyweight: 'Peso corporal',
    bodyweightLabel: 'Peso corporal (kg)',
    bodyweightRange: 'Entre 20 e 300 kg.',
    sex: 'Sexo',
    height: 'Altura',
    heightLabel: 'Altura (cm)',
    heightRange: 'Entre 100 e 250 cm.',
    goal: 'Objetivo',
    weeklyFrequency: 'Dias de treino por semana',
    weeklyFrequencyLabel: 'Sessões / semana',
    weeklyFrequencyRange: 'Entre 1 e 14.',
    unit: 'Unidade de peso',
    unitDescription:
      'Muda como os pesos são exibidos e informados. Seus dados são sempre salvos em kg, então trocar de unidade nunca altera sessões anteriores.',
    effortScale: 'Escala de esforço',
    effortScaleDescription:
      'Muda como o esforço é exibido e informado. As séries sempre salvam as repetições em reserva (RPE = 10 - RIR), então trocar de escala nunca altera sessões anteriores.',
    effortRir: 'RIR (repetições em reserva)',
    effortRpe: 'RPE (esforço percebido)',
    notSet: 'Não definido',
    fixFields: 'Corrija os campos destacados.',
    saved: 'Perfil atualizado.',
    saveError: 'Não foi possível salvar o perfil.',
    male: 'Masculino',
    female: 'Feminino',
    other: 'Outro',
    strength: 'Força',
    hypertrophy: 'Hipertrofia',
    fatLoss: 'Perda de gordura',
    recomp: 'Recomposição corporal',
    generalFitness: 'Condicionamento geral',
    kilograms: 'Quilogramas (kg)',
    pounds: 'Libras (lb)',
    distanceUnit: 'Unidade de distância',
    distanceUnitDescription:
      'Muda como a distância, o ritmo e a velocidade do cardio são exibidos e informados. As distâncias são sempre salvas em metros, então trocar de unidade nunca altera sessões anteriores. Automática segue a unidade de peso: milhas com libras, quilômetros com quilogramas.',
    distanceAuto: 'Automática (segue a unidade de peso)',
    kilometers: 'Quilômetros (km)',
    miles: 'Milhas (mi)',
  },
  backup: {
    title: 'Dados',
    description: 'Backup local ou restauração a partir de um arquivo JSON.',
    export: 'Exportar todos os meus dados (JSON)',
    exportDone: 'Exportação baixada.',
    exportError: 'A exportação falhou.',
    import: 'Importar um backup',
    invalidJson: 'Arquivo JSON inválido.',
    importDone: 'Importação concluída. Os dados existentes foram substituídos.',
    importError: 'A importação falhou.',
    confirmTitle: 'Confirmar a importação',
    confirmDescription:
      'O arquivo {file} vai substituir todos os seus dados atuais (programas, sessões, séries, metas, histórico de peso corporal, registros de prontidão, conversas com o coach). Esta ação não pode ser desfeita.',
    replace: 'Sim, substituir',
  },
  imports: {
    title: 'Importar histórico de treino',
    description: 'Importe treinos exportados de outro app de treino.',
    source: 'App de origem',
    strongUnit: 'Unidade de peso do Strong',
    chooseFile: 'Escolher arquivo {kind}',
    chooseFitFiles: 'Escolher arquivos FIT',
    fileTooLarge: 'Um arquivo é grande demais: o limite é de 5 MB por arquivo.',
    fitLimit: 'Até {count} arquivos FIT de uma vez.',
    previewFailed: 'A pré-visualização falhou.',
    importFailed: 'A importação falhou.',
    confirm: 'Confirmar a importação',
    previewOf: 'Pré-visualização de {file}',
    cardioTitle: 'Importar uma atividade {kind}',
    appTitle: 'Importar de {app}',
    cardioDescription:
      'Traga um treino de cardio: {hint}. Confira a pré-visualização aqui e depois confirme.',
    appDescription:
      'Traga seu histórico de treino do app {app}: {hint}, confira a pré-visualização aqui e depois confirme.',
    activitiesSummary:
      '{count, plural, one {# atividade} other {# atividades}} para importar{skipped, plural, =0 {} one { · # ignorada} other { · # ignoradas}}',
    possibleDuplicate: 'possível duplicata',
    fileSkipped: 'Arquivo {index} ignorado: {error}',
    importSessions: 'Importar {count, plural, one {# sessão} other {# sessões}}',
    cardioSession: '1 sessão de cardio ({sport}) em {date}',
    loggedAs: 'registrada como {name}',
    duplicateWarning:
      'Possível duplicata: você já tem uma sessão que começa a menos de 2 minutos desta atividade.',
    strengthSummary:
      '{sessions, plural, one {# sessão} other {# sessões}}, {sets, plural, one {# série} other {# séries}} para importar',
    newExercises:
      '{count, plural, one {# exercício novo será criado} other {# exercícios novos serão criados}}: {names}',
    duplicatesSkipped:
      '{count, plural, one {# duplicata exata será ignorada} other {# duplicatas exatas serão ignoradas}}',
    cardioIncluded:
      '{count, plural, one {# série de cardio incluída} other {# séries de cardio incluídas}} (duração/distância)',
    cardioSkipped:
      '{count, plural, one {# linha de cardio sem uma duração utilizável será ignorada} other {# linhas de cardio sem uma duração utilizável serão ignoradas}}',
    nonSetRowsSkipped:
      '{count, plural, one {# linha de temporizador de descanso ou de nota (não é uma série) será ignorada} other {# linhas de temporizador de descanso ou de nota (não são séries) serão ignoradas}}',
    existingDates: 'Você já tem sessões nestas datas: {dates}',
    unreadable:
      '{count, plural, one {# linha não pôde ser lida e será ignorada:} other {# linhas não puderam ser lidas e serão ignoradas:}}',
    lineError: 'Linha {line}: {reason}',
    moreErrors: '... e mais {count}',
    importDone:
      '{sessions, plural, one {# sessão importada} other {# sessões importadas}}, {sets, plural, one {# série} other {# séries}}{exercises, plural, =0 {} one {, # exercício novo} other {, # exercícios novos}}.',
    fitImportDone:
      '{sessions, plural, one {# sessão importada} other {# sessões importadas}}{exercises, plural, =0 {} one {, # exercício novo} other {, # exercícios novos}}{skipped, plural, =0 {.} one { (# arquivo ignorado).} other { (# arquivos ignorados).}}',
    file: 'Arquivo {format}',
    exportHints: {
      strong: 'exporte como CSV (Settings e depois Export data)',
      hevy: 'exporte como CSV (Settings e depois Export & Import Data)',
      gymcoach:
        'use o CSV exportado do histórico ou uma tabela com as mesmas colunas (session_date, workout, exercise, set_number, external_load_kg, reps, ...)',
      tcx: 'exporte a atividade como TCX da plataforma do relógio (Garmin Connect, Polar Flow, ...) para importar uma sessão de cardio com duração, distância e frequência cardíaca',
      gpx: 'exporte a rota como GPX do Strava, Komoot ou Apple Fitness para importar uma sessão de cardio com duração, distância e frequência cardíaca',
      fit: 'exporte a atividade como FIT do seu relógio Garmin ou outro para importar uma sessão de cardio com duração, distância e frequência cardíaca',
      appleHealth:
        'no app Saúde, toque na sua foto de perfil, depois em Exportar Todos os Dados de Saúde, e escolha o arquivo export.zip criado (ou o export.xml dentro dele)',
      strava:
        'em strava.com abra Configurações, Minha conta, depois Começar em Baixe ou exclua sua conta, solicite seu arquivo e escolha o zip que o Strava envia por e-mail',
    },
    appleHealth: {
      description:
        'Traga seus treinos de cardio do Apple Saúde: {hint}. Confira a prévia aqui e confirme.',
      chooseFile: 'Escolher export.zip',
      privacy:
        'A exportação é lida neste dispositivo, seja qual for o tamanho: apenas os resumos dos treinos (tipo, data, duração, distância, frequência cardíaca) e os registros de peso corporal são enviados ao seu servidor GymCoach. Os treinos de força são ignorados, e os que já estão no seu histórico não são importados duas vezes.',
      reading: 'Lendo a exportação: {read} de {total} MB',
      sending: 'Enviando o lote {done} de {total}',
      waiting: 'Limite de importação atingido, continuando em {seconds} s',
      nothingFound: 'Nenhum treino ou registro de peso corporal encontrado neste arquivo.',
      noExportXml:
        'Este arquivo compactado não contém export.xml. Escolha o export.zip criado pelo app Saúde.',
      unreadable: 'Não foi possível ler este arquivo.',
      tooManyFiles:
        'Este arquivo compactado contém mais de {limit, number} arquivos e não pode ser lido aqui.',
      tooLarge:
        'Esta exportação é grande demais para ser lida aqui: seus dados passam de {limit} GB depois de descompactados.',
      workouts:
        '{count, plural, one {# treino de cardio} other {# treinos de cardio}} para importar',
      byType: '{name}: {count}',
      duplicates:
        '{count, plural, one {# treino que já está no seu histórico será ignorado} other {# treinos que já estão no seu histórico serão ignorados}}',
      strengthSkipped:
        '{count, plural, one {# treino de força será ignorado} other {# treinos de força serão ignorados}}',
      invalidSkipped:
        '{count, plural, one {# treino sem data ou duração utilizável será ignorado} other {# treinos sem data ou duração utilizável serão ignorados}}',
      conflicts:
        '{count, plural, one {# treino não pode ser importado} other {# treinos não podem ser importados}}: um dos seus exercícios que não são de cardio já tem esse nome',
      bodyMass:
        'Importar também {count, plural, one {# registro de peso corporal} other {# registros de peso corporal}}',
      bodyMassDuplicates:
        '{count, plural, one {# registro de peso corporal de um dia já preenchido será ignorado} other {# registros de peso corporal de dias já preenchidos serão ignorados}}',
      done:
        '{sessions, plural, one {# treino importado} other {# treinos importados}}{weights, plural, =0 {} one {, # registro de peso corporal} other {, # registros de peso corporal}}{skipped, plural, =0 {.} one { (# ignorado).} other { (# ignorados).}}',
    },
    strava: {
      description:
        'Traga suas atividades do Strava: {hint}. Confira a prévia aqui e depois confirme.',
      chooseFile: 'Escolher o arquivo do Strava',
      privacy:
        'O arquivo é descompactado neste dispositivo: apenas os arquivos de atividade (FIT, GPX, TCX) são enviados ao seu servidor GymCoach; as fotos e todo o resto nunca são lidos. As importações são limitadas a 10 solicitações por minuto, então um histórico longo leva um tempo: mantenha esta aba aberta. As atividades que já estão no seu histórico não são importadas duas vezes.',
      checking:
        'Verificando o arquivo: {read} de {total} MB, {count, plural, one {# atividade verificada} other {# atividades verificadas}}',
      importing:
        'Importando: {read} de {total} MB, {count, plural, one {# atividade enviada} other {# atividades enviadas}}',
      waiting: 'Limite de importação atingido, continuando em {seconds} s',
      cancelled: 'Importação cancelada. Nada foi importado.',
      cancelledAfterStart:
        'Importação cancelada. As atividades já importadas permanecem no seu histórico.',
      notZip: 'Este arquivo não é um zip. Escolha o zip que o Strava enviou por e-mail.',
      notStrava:
        'Este arquivo não contém activities.csv nem a pasta activities. Escolha o zip que o Strava enviou por e-mail.',
      unreadable: 'Não foi possível ler este arquivo.',
      tooManyFiles:
        'Este arquivo compactado contém mais de {limit, number} arquivos e não pode ser lido aqui.',
      activities:
        '{count, plural, one {# atividade para importar} other {# atividades para importar}}',
      byType: '{name}: {count}',
      duplicates:
        '{count, plural, one {# atividade que já está no seu histórico será ignorada} other {# atividades que já estão no seu histórico serão ignoradas}}',
      withoutFile:
        '{count, plural, one {# atividade sem arquivo (inserida à mão no Strava) será ignorada} other {# atividades sem arquivo (inseridas à mão no Strava) serão ignoradas}}',
      unsupported:
        '{count, plural, one {# arquivo em um formato que o GymCoach não lê será ignorado} other {# arquivos em um formato que o GymCoach não lê serão ignorados}}',
      tooLarge:
        '{count, plural, one {# arquivo com mais de 5 MB será ignorado} other {# arquivos com mais de 5 MB serão ignorados}}',
      unreadableFiles:
        '{count, plural, one {# arquivo que não pôde ser lido será ignorado} other {# arquivos que não puderam ser lidos serão ignorados}}',
      skippedFiles: 'Arquivos que serão ignorados',
      done:
        '{sessions, plural, one {# atividade importada} other {# atividades importadas}}{skipped, plural, =0 {.} one { (# ignorada).} other { (# ignoradas).}}',
    },
  },
  mcp: {
    title: 'ChatGPT e MCP',
    description:
      'Conecte um agente de IA externo aos seus dados do GymCoach. Os tokens podem ser revogados a qualquer momento.',
    keyName: 'Nome da conexão',
    create: 'Criar conexão',
    created: 'Conexão MCP criada.',
    createError: 'Não foi possível criar a conexão MCP.',
    permissions: 'Permissões para alterar os dados salvos',
    permissionsDescription:
      'A leitura é sempre permitida. Ative apenas o que esta conexão pode alterar; o agente ainda mostra cada alteração para você confirmar. As permissões não podem ser editadas depois: crie uma nova conexão.',
    scopes: {
      programsWrite: {
        name: 'Programas',
        description:
          'Criar e editar programas, seus treinos e exercícios, e ativar um programa.',
      },
      equipmentWrite: {
        name: 'Equipamentos da academia',
        description:
          'Atualizar pesos livres, equipamentos e suas fotos, e o equipamento registrado em séries anteriores.',
      },
      profileWrite: {
        name: 'Perfil',
        description:
          'Atualizar propriedades do perfil, como o seu peso corporal atual.',
      },
      sessionsWrite: {
        name: 'Histórico de treinos',
        description:
          'Registrar treinos passados com seus exercícios e séries. Sessões salvas nunca são alteradas nem excluídas. As séries registradas contam para seus recordes, metas e conselhos do coach.',
      },
    },
    readyTitle: 'A URL do conector do ChatGPT está pronta',
    readyDescription:
      'Copie agora. A parte secreta só é mostrada uma vez. No ChatGPT, escolha sem autenticação, porque a URL já contém um token privado.',
    copied: 'URL do conector copiada.',
    copy: 'Copiar a URL do conector',
    activeKeys: 'Conexões ativas',
    noKeys: 'Nenhuma conexão MCP ainda.',
    grants: 'Pode alterar: {scopes}',
    readOnly: 'Somente leitura',
    lastUsed: 'usada em {date}',
    revoke: 'Revogar conexão',
    revoked: 'Conexão MCP revogada.',
    revokeError: 'Não foi possível revogar a conexão MCP.',
    activity: {
      show: 'Chamadas recentes',
      hide: 'Ocultar chamadas recentes',
      title: 'Chamadas de escrita recentes desta conexão',
      loading: 'Carregando...',
      empty: 'Ainda não há chamadas de escrita.',
      error: 'Não foi possível carregar as chamadas recentes.',
      outcome: {
        ok: 'Concluída',
        refused: 'Recusada',
        error: 'Falhou',
      },
    },
  },
} satisfies MessageShape<typeof english>;
