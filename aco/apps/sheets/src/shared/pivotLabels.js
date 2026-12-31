// 结果单元格也是公式、筛选和协作的输入。按创建时的语言生成，不能跟随查看者或服务端的系统语言。
// 只保留写入工作簿的文案，避免公式引擎加载所有客户端词典。与菜单共用的术语由测试逐项核对。
const labels = {
  "de": {
    hint: "Wähle rechts Zeilen-, Spalten- und Wertefelder aus, um eine Pivot-Tabelle zu erstellen.",
    valueHint: "Füge unter „Wert“ ein Feld hinzu, das du zusammenfassen möchtest.",
    column: "Spalte {0}", blank: "(Leer)", value: "Wert", total: "Gesamtsumme",
    subtotal: "{0} gesamt", metric: "{0}: {1}", quarter: "Q{1} {0}",
    months: "Jan. Feb. März Apr. Mai Juni Juli Aug. Sept. Okt. Nov. Dez.".split(" "),
    agg: {
      sum: "Summe", counta: "Anzahl", distinct: "Anzahl eindeutiger Werte", count: "Anzahl der Zahlen", avg: "Mittelwert",
      max: "Maximum", min: "Minimum", product: "Produkt",
      stdev: "Standardabweichung", stdevp: "Standardabweichung (Gesamt)",
      var: "Varianz", varp: "Varianz (Gesamt)", median: "Median",
    },
  },
  "en": {
    hint: "Choose row, column and value fields on the right to create a pivot table.",
    valueHint: "Add a field to summarize under “Value”.",
    column: "Column {0}", blank: "(Blanks)", value: "Value", total: "Grand total",
    subtotal: "{0} total", metric: "{0}: {1}", quarter: "Q{1} {0}",
    months: "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" "),
    agg: {
      sum: "Sum", counta: "Count", distinct: "Count Distinct", count: "Count Numbers", avg: "Average",
      max: "Maximum", min: "Minimum", product: "Product",
      stdev: "Standard deviation", stdevp: "Population Standard Deviation",
      var: "Variance", varp: "Population Variance", median: "Median",
    },
  },
  "es": {
    hint: "Elige los campos de fila, columna y valor a la derecha para crear una tabla dinámica.",
    valueHint: "Añade a «Valor» el campo que quieres resumir.",
    column: "Columna {0}", blank: "(Vacío)", value: "Valor", total: "Total general",
    subtotal: "Total de {0}", metric: "{0}: {1}", quarter: "T{1} {0}",
    months: "ene feb mar abr may jun jul ago sept oct nov dic".split(" "),
    agg: {
      sum: "Suma", counta: "Recuento", distinct: "Recuento de valores únicos", count: "Recuento de números", avg: "Promedio",
      max: "Máximo", min: "Mínimo", product: "Producto",
      stdev: "Desviación estándar", stdevp: "Desviación estándar de la población",
      var: "Varianza", varp: "Varianza de la población", median: "Mediana",
    },
  },
  "fr": {
    hint: "Sélectionnez les champs de ligne, de colonne et de valeur à droite pour créer un tableau croisé dynamique.",
    valueHint: "Ajoutez un champ à synthétiser sous « Valeur ».",
    column: "Colonne {0}", blank: "(Vide)", value: "Valeur", total: "Total général",
    subtotal: "Total de {0}", metric: "{0} : {1}", quarter: "T{1} {0}",
    months: "janv. févr. mars avr. mai juin juil. août sept. oct. nov. déc.".split(" "),
    agg: {
      sum: "Somme", counta: "Nombre", distinct: "Nombre de valeurs distinctes", count: "Nombre de valeurs numériques", avg: "Moyenne",
      max: "Maximum", min: "Minimum", product: "Produit",
      stdev: "Écart-type", stdevp: "Écart-type de la population",
      var: "Variance", varp: "Variance de la population", median: "Médiane",
    },
  },
  "ja": {
    hint: "右側で行、列、値のフィールドを選択して、ピボットテーブルを作成します。",
    valueHint: "「値」に集計するフィールドを追加してください。",
    column: "列 {0}", blank: "（空白）", value: "値", total: "総計",
    subtotal: "{0} の集計", metric: "{0}：{1}", quarter: "{0}年第{1}四半期",
    agg: {
      sum: "合計", counta: "個数", distinct: "重複しない値の個数", count: "数値の件数", avg: "平均",
      max: "最大値", min: "最小値", product: "積",
      stdev: "標準偏差", stdevp: "母標準偏差",
      var: "分散", varp: "母分散", median: "中央値",
    },
  },
  "ko": {
    hint: "오른쪽에서 행, 열, 값 필드를 선택해 피벗 테이블을 만드세요.",
    valueHint: "‘값’에 집계할 필드를 추가하세요.",
    column: "{0} 열", blank: "(빈 값)", value: "값", total: "총합계",
    subtotal: "{0} 소계", metric: "{0}: {1}", quarter: "{0}년 {1}분기",
    agg: {
      sum: "합계", counta: "개수", distinct: "고유 값 개수", count: "숫자 개수", avg: "평균",
      max: "최댓값", min: "최솟값", product: "곱",
      stdev: "표준 편차", stdevp: "모집단 표준편차",
      var: "분산", varp: "모집단 분산", median: "중앙값",
    },
  },
  "pl": {
    hint: "Wybierz pola wierszy, kolumn i wartości po prawej stronie, aby utworzyć tabelę przestawną.",
    valueHint: "W sekcji „Wartość” dodaj pole do podsumowania.",
    column: "Kolumna {0}", blank: "(Puste)", value: "Wartość", total: "Suma łączna",
    subtotal: "{0} — suma częściowa", metric: "{0}: {1}", quarter: "{1}. kw. {0}",
    months: "sty lut mar kwi maj cze lip sie wrz paź lis gru".split(" "),
    agg: {
      sum: "Suma", counta: "Liczba elementów", distinct: "Liczba unikalnych wartości", count: "Liczba wartości liczbowych", avg: "Średnia",
      max: "Maksimum", min: "Minimum", product: "Iloczyn",
      stdev: "Odchylenie standardowe", stdevp: "Odchylenie standardowe populacji",
      var: "Wariancja", varp: "Wariancja populacji", median: "Mediana",
    },
  },
  "pt-BR": {
    hint: "Selecione os campos de linha, coluna e valor à direita para criar uma tabela dinâmica.",
    valueHint: "Em “Valor”, adicione o campo a ser resumido.",
    column: "Coluna {0}", blank: "(Vazio)", value: "Valor", total: "Total geral",
    subtotal: "Total de {0}", metric: "{0}: {1}", quarter: "{1}º tri. de {0}",
    months: "jan fev mar abr mai jun jul ago set out nov dez".split(" "),
    agg: {
      sum: "Soma", counta: "Contagem", distinct: "Contagem de valores distintos", count: "Contagem de números", avg: "Média",
      max: "Máximo", min: "Mínimo", product: "Produto",
      stdev: "Desvio padrão", stdevp: "Desvio padrão populacional",
      var: "Variância", varp: "Variância populacional", median: "Mediana",
    },
  },
  "ru": {
    hint: "Чтобы создать сводную таблицу, выберите справа поля строк, столбцов и значений.",
    valueHint: "Добавьте в раздел «Значение» поле для подведения итогов.",
    column: "Столбец {0}", blank: "(Пусто)", value: "Значение", total: "Общий итог",
    subtotal: "Итого по группе «{0}»", metric: "{0}: {1}", quarter: "{1}-й кв. {0}",
    months: "янв. февр. март апр. май июнь июль авг. сент. окт. нояб. дек.".split(" "),
    agg: {
      sum: "Сумма", counta: "Количество", distinct: "Количество уникальных значений", count: "Количество чисел", avg: "Среднее",
      max: "Максимум", min: "Минимум", product: "Произведение",
      stdev: "Стандартное отклонение", stdevp: "Стандартное отклонение генеральной совокупности",
      var: "Дисперсия", varp: "Дисперсия генеральной совокупности", median: "Медиана",
    },
  },
  "sv": {
    hint: "Välj rad-, kolumn- och värdefält till höger för att skapa en pivottabell.",
    valueHint: "Lägg till ett fält som ska sammanställas under ”Värde”.",
    column: "Kolumn {0}", blank: "(Tom)", value: "Värde", total: "Totalsumma",
    subtotal: "{0} totalt", metric: "{0}: {1}", quarter: "K{1} {0}",
    months: "jan feb mars apr maj juni juli aug sep okt nov dec".split(" "),
    agg: {
      sum: "Summa", counta: "Antal", distinct: "Antal unika värden", count: "Antal tal", avg: "Medelvärde",
      max: "Maximum", min: "Minimum", product: "Produkt",
      stdev: "Standardavvikelse", stdevp: "Standardavvikelse för population",
      var: "Varians", varp: "Varians för population", median: "Median",
    },
  },
  "zh": {
    hint: "在右侧选择行、列和值字段，生成数据透视表",
    valueHint: "请在「值」中添加要汇总的字段",
    column: "列{0}", blank: "（空白）", value: "值", total: "总计",
    subtotal: "{0} 汇总", metric: "{0}项:{1}", quarter: "{0}年第{1}季度",
    agg: {
      sum: "求和", counta: "计数", distinct: "去重计数", count: "数值计数", avg: "平均值",
      max: "最大值", min: "最小值", product: "乘积",
      stdev: "标准偏差", stdevp: "总体标准偏差",
      var: "方差", varp: "总体方差", median: "中位数",
    },
  },
};

export function isPivotLocale(locale) {
  return typeof locale === "string" && Object.hasOwn(labels, locale);
}

export function pivotLabels(locale) {
  return isPivotLocale(locale) ? labels[locale] : labels.zh;
}

// Single pass so field names containing "$&", "{0}", etc. are always literal.
const fill = (pattern, ...parts) => pattern.replace(/\{(\d)\}/g, (_, i) => parts[i]);

export const pivotColumnName = (locale, n) => fill(pivotLabels(locale).column, n);
export const pivotSubtotal = (locale, name) => fill(pivotLabels(locale).subtotal, name);
export function pivotMetric(locale, agg, name) {
  const text = pivotLabels(locale);
  return fill(text.metric, text.agg[agg] ?? text.agg.sum, name);
}

export function pivotDate(locale, unit, date, serial) {
  const text = pivotLabels(locale);
  const y = date.getUTCFullYear(), m = date.getUTCMonth() + 1;
  const year = text.months ? String(y) : y + (locale === "ko" ? "년" : "年");
  const month = text.months?.[m - 1] ?? m + (locale === "ko" ? "월" : "月");
  switch (unit) {
    case "year": return { label: year, sort: y };
    case "quarter": {
      const quarter = Math.ceil(m / 3);
      return { label: fill(text.quarter, y, quarter), sort: y * 10 + quarter };
    }
    case "month": return { label: month, sort: m };
    case "yearMonth": return { label: text.months ? month + " " + year : year + (locale === "ko" ? " " : "") + month, sort: y * 100 + m };
    default: return { label: `${y}/${m}/${date.getUTCDate()}`, sort: Math.floor(serial) };
  }
}
