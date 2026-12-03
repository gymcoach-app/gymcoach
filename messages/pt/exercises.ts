import { exercises as english } from '../en/exercises';
import type { MessageShape } from '@/i18n/message-types';

export const exercises = {
  title: 'Catálogo de exercícios',
  savedCount:
    '{count, plural, =0 {Nenhum exercício salvo.} one {# exercício salvo.} other {# exercícios salvos.}}',
  search: 'Buscar exercícios pelo nome',
  emptyTitle: 'Nenhum exercício',
  emptyDescription:
    'O catálogo está vazio. Adicione seu primeiro exercício para poder usá-lo em um programa.',
  noMatchTitle: 'Nenhum exercício encontrado',
  noMatchDescription: 'Nenhum nome de exercício corresponde a “{query}”. Tente outra busca.',
  restSeconds: 'descanso {seconds} s',
  editTitle: 'Editar exercício',
  addTitle: 'Adicionar um exercício',
  formDescription: 'Informe o nome, o grupo muscular e a categoria.',
  muscleGroup: 'Grupo muscular',
  category: 'Categoria',
  equipmentType: 'Tipo de equipamento',
  defaultRest: 'Descanso padrão (segundos)',
  bodyweight: 'Exercício com peso corporal',
  bodyweightDescription:
    'Em barras fixas, paralelas e flexões, a tonelagem efetiva inclui seu peso corporal. Informe só a carga adicional; use um valor negativo para assistência.',
  notes: 'Notas / instruções (opcional)',
  created: 'Exercício criado.',
  updated: 'Exercício atualizado.',
  deleted: 'Exercício excluído.',
  saveError: 'Não foi possível salvar o exercício.',
  deleteError: 'Não foi possível excluir o exercício.',
  favorites: 'Favoritos',
  favorite: 'Adicionar {name} aos favoritos',
  unfavorite: 'Remover {name} dos favoritos',
  favoriteError: 'Não foi possível atualizar seus favoritos.',
  deleteTitle: 'Excluir este exercício?',
  deleteDescription:
    '{name} será removido do catálogo. Ele não pode ser excluído enquanto estiver em um programa ou no histórico de treino.',
  deleting: 'Excluindo...',
  media: {
    button: 'Técnica',
    open: 'Ver a técnica de {name}',
    description:
      'As imagens de início e fim se alternam automaticamente. Pause para observar qualquer uma das posições.',
    start: 'Início',
    finish: 'Fim',
    startAlt: 'Posição inicial de {name}',
    finishAlt: 'Posição final de {name}',
    showStart: 'Mostrar a posição inicial',
    showFinish: 'Mostrar a posição final',
    play: 'Reproduzir animação',
    pause: 'Pausar animação',
    similarVariant: 'Variação parecida',
    equipment: 'Equipamento',
    equipmentDescription:
      'Equipamento necessário: {equipment}. As imagens também mostram como o equipamento ou a máquina deve ser e estar posicionado.',
    disclaimer:
      'Use as imagens como referência visual, não como substituto de um treinador. Pare se o movimento causar dor aguda.',
    source: 'Fonte: {source} · {license}',
    missing: 'Ainda não há imagens locais verificadas para este exercício personalizado.',
    searchCommons: 'Buscar no Wikimedia Commons',
    unavailable:
      'Não foi possível carregar esta imagem. As imagens já vistas online continuam disponíveis offline.',
  },
  detail: {
    back: 'Voltar aos exercícios',
    backToSession: 'Voltar ao treino',
    information: 'Informações do exercício',
    muscle: 'Grupo muscular principal',
    equipment: 'Equipamento',
    defaultRest: 'Descanso padrão',
    seconds: 's',
    history: 'Histórico de treino',
    openChart: 'Gráfico de progresso',
    noHistory: 'Ainda não há séries concluídas neste exercício.',
    openSession: 'Abrir treino',
  },
  // Catalog filters (issue #402).
  filters: {
    title: 'Filtros',
    muscles: '{count, plural, =0 {Músculos} other {Músculos (#)}}',
    muscleListLabel: 'Filtrar por grupo muscular',
    muscleHint: 'Toque em um músculo na figura ou escolha na lista.',
    otherHint: 'Cardio e exercícios sem classificação ficam em Outro.',
    gymOnly: 'Só o que minha academia tem',
    gymSelect: 'Academia',
    gymRule:
      'Comparado com os equipamentos salvos de {gym}. Exercícios com halteres e com barra ficam ocultos quando a academia não tem esses pesos, assim como qualquer exercício marcado como indisponível nesta academia. Exercícios com peso corporal, em máquina, no cabo e de cardio, e exercícios sem tipo de equipamento definido, continuam na lista.',
    gymEmpty:
      'Ainda não há equipamentos salvos para {gym}, por isso os exercícios com halteres e com barra ficam ocultos, assim como qualquer exercício marcado como indisponível nesta academia. Exercícios com peso corporal, em máquina, no cabo e de cardio, e exercícios sem tipo de equipamento definido, continuam na lista.',
    noGym:
      'Salve uma academia e seus equipamentos para ver só os exercícios que você pode fazer lá.',
    manageGyms: 'Academias e equipamentos',
    clear: 'Limpar filtros',
    noResultsTitle: 'Nenhum exercício corresponde a estes filtros',
    noResultsDescription:
      'Nada no catálogo corresponde ao mesmo tempo à busca, aos músculos e aos equipamentos da academia.',
    resultCount:
      '{count, plural, =0 {Nenhum exercício exibido.} one {# exercício exibido.} other {# exercícios exibidos.}}',
  },
  muscleGroups: {
    chest: 'Peito',
    backWidth: 'Costas (largura)',
    backThickness: 'Costas (espessura)',
    shouldersFront: 'Deltoide anterior',
    shouldersLateral: 'Deltoide lateral',
    shouldersRear: 'Deltoide posterior',
    biceps: 'Bíceps',
    triceps: 'Tríceps',
    forearms: 'Antebraços',
    quads: 'Quadríceps',
    hamstrings: 'Posteriores de coxa',
    glutes: 'Glúteos',
    calves: 'Panturrilhas',
    abs: 'Abdômen',
    lowerBack: 'Lombar',
    other: 'Outro',
  },
  categories: {
    compound: 'Composto',
    isolation: 'Isolado',
    cardio: 'Cardio',
  },
  equipmentTypes: {
    dumbbell: 'Halteres',
    barbell: 'Barra',
    machine: 'Máquina',
    cable: 'Polia',
    bodyweight: 'Peso corporal',
    cardio: 'Equipamento de cardio',
    other: 'Outro / sem restrição',
  },
  // Compact forms for the catalog card, where the label shares a line with
  // the category and rest time at mobile width (issue #330).
  equipmentTypesShort: {
    dumbbell: 'Halteres',
    barbell: 'Barra',
    machine: 'Máquina',
    cable: 'Polia',
    bodyweight: 'Peso corp.',
    cardio: 'Cardio',
    other: 'Qualquer',
  },
} satisfies MessageShape<typeof english>;
