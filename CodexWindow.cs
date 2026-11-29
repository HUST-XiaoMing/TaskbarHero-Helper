using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class CodexItemRow
{
    public string key { get; set; }
    public string name { get; set; }
    public string quality { get; set; }
    public string type { get; set; }
    public string family { get; set; }
    public int? level { get; set; }
}

internal sealed class CodexSourceRow
{
    public string name { get; set; }
    public string details { get; set; }
    public string url { get; set; }
}

internal sealed class CodexItemDetail
{
    public string key { get; set; }
    public string name { get; set; }
    public string quality { get; set; }
    public string type { get; set; }
    public int? level { get; set; }
    public string description { get; set; }
    public List<string> stats { get; set; }
    public List<CodexSourceRow> sources { get; set; }
}

internal sealed class CodexMarketCandidate
{
    public string marketHashName { get; set; }
    public string name { get; set; }
    public string url { get; set; }
}

internal sealed class CodexMarketQuote
{
    public string status { get; set; }
    public string confidence { get; set; }
    public string marketUrl { get; set; }
    public string currency { get; set; }
    public string observedAt { get; set; }
    public string lowestPrice { get; set; }
    public string medianPrice { get; set; }
    public string listingCount { get; set; }
    public string volume { get; set; }
    public string source { get; set; }
    public string message { get; set; }
    public List<CodexMarketCandidate> candidates { get; set; }
}

internal sealed class CodexReport
{
    public bool ok { get; set; }
    public string message { get; set; }
    public string version { get; set; }
    public int? total { get; set; }
    public int? sourceCount { get; set; }
    public List<CodexItemRow> items { get; set; }
    public CodexItemDetail selectedItem { get; set; }
    public CodexMarketQuote market { get; set; }
    public CodexFilterOptions filterOptions { get; set; }
    public CodexFilters filters { get; set; }
}

internal sealed class CodexFilterOption
{
    public string key { get; set; }
    public string label { get; set; }
    public string part { get; set; }
    public override string ToString() { return label ?? key ?? ""; }
}

internal sealed class CodexFilterOptions
{
    public List<CodexFilterOption> qualities { get; set; }
    public List<CodexFilterOption> parts { get; set; }
    public List<CodexFilterOption> gearTypes { get; set; }
    public List<CodexFilterOption> materialTypes { get; set; }
    public List<CodexFilterOption> stats { get; set; }
    public int? minLevel { get; set; }
    public int? maxLevel { get; set; }
    public bool uniqueSupported { get; set; }
}

internal sealed class CodexFilters
{
    public string quality { get; set; }
    public string part { get; set; }
    public string gearType { get; set; }
    public string materialType { get; set; }
    public string stat { get; set; }
    public int? minLevel { get; set; }
    public int? maxLevel { get; set; }
    public string sort { get; set; }
    public bool uniqueOnly { get; set; }
    public bool includeRetired { get; set; }
}

internal sealed class CodexRequest
{
    internal int serial;
    internal string search, family, item, gameDirectory;
    internal bool market;
    internal CodexFilters filters;
}

internal sealed class CodexWindow : Form
{
    private readonly Func<string> gameDirectory;
    private readonly TextBox search = new TextBox();
    private readonly ComboBox family = new ComboBox();
    private readonly ComboBox quality = new ComboBox();
    private readonly ComboBox part = new ComboBox();
    private readonly ComboBox gearType = new ComboBox();
    private readonly ComboBox materialType = new ComboBox();
    private readonly ComboBox stat = new ComboBox();
    private readonly ComboBox ordering = new ComboBox();
    private readonly TextBox minLevel = new TextBox();
    private readonly TextBox maxLevel = new TextBox();
    private readonly CheckBox uniqueOnly = new CheckBox();
    private readonly CheckBox includeRetired = new CheckBox();
    private readonly ToolTip filterTips = new ToolTip();
    private CodexFilterOptions filterOptions;
    private readonly Label status = new Label();
    private readonly Label itemTitle = new Label();
    private readonly TextBox description = new TextBox();
    private readonly TextBox marketText = new TextBox();
    private readonly DataGridView items = new DataGridView();
    private readonly DataGridView sources = new DataGridView();
    private readonly Button marketButton = new Button();
    private readonly Button openMarket = new Button();
    private readonly BackgroundWorker worker = new BackgroundWorker();
    private readonly System.Windows.Forms.Timer debounce = new System.Windows.Forms.Timer();
    private int serial;
    private int runningSerial;
    private bool replacing;
    private bool suppressFilterEvents;
    private bool resetListScroll;
    private CodexRequest pending;
    private CodexItemDetail selected;
    private string marketUrl;

    internal CodexWindow(Font font, Func<string> directory)
    {
        gameDirectory = directory;
        Text = "物品图鉴 · 装备、材料与市场参考";
        Font = font;
        AutoScaleMode = AutoScaleMode.Dpi;
        StartPosition = FormStartPosition.CenterParent;
        ClientSize = new Size(1060, 650);
        MinimumSize = new Size(860, 530);
        BackColor = Color.White;
        var layout = new TableLayoutPanel {Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 3, Padding = new Padding(14)};
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        var filtersPanel = (TableLayoutPanel)BuildFilterPanel();
        layout.Controls.Add(filtersPanel, 0, 0);
        status.AutoSize = true;
        status.Dock = DockStyle.Fill;
        status.Padding = new Padding(0, 5, 0, 9);
        status.Text = "正在读取本地图鉴…";
        layout.Controls.Add(status, 0, 1);
        var body = new TableLayoutPanel {Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty};
        body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 35));
        body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 65));
        body.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        ConfigureGrid(items);
        items.Columns.Add(Column("名称", 145));
        items.Columns.Add(Column("等级", 45));
        items.Columns.Add(Column("品质", 55));
        items.Columns.Add(Column("类型", 70));
        body.Controls.Add(items, 0, 0);
        var details = new TableLayoutPanel {Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 5, Margin = new Padding(12, 0, 0, 0)};
        details.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        details.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        details.RowStyles.Add(new RowStyle(SizeType.Percent, 25));
        details.RowStyles.Add(new RowStyle(SizeType.Percent, 40));
        details.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        details.RowStyles.Add(new RowStyle(SizeType.Percent, 35));
        itemTitle.AutoSize = true;
        itemTitle.Font = new Font(font.FontFamily, 11, FontStyle.Bold);
        itemTitle.Dock = DockStyle.Fill;
        itemTitle.Padding = new Padding(0, 0, 0, 7);
        itemTitle.Text = "选择物品查看详情";
        details.Controls.Add(itemTitle, 0, 0);
        ConfigureText(description);
        details.Controls.Add(description, 0, 1);
        ConfigureGrid(sources);
        sources.Columns.Add(Column("掉落来源（双击查看关卡）", 100));
        sources.Columns.Add(Column("条件与获取方式", 200));
        details.Controls.Add(sources, 0, 2);
        var actions = new FlowLayoutPanel {Dock = DockStyle.Fill, AutoSize = true, WrapContents = false, Padding = new Padding(0, 7, 0, 4)};
        marketButton.Text = "查市场价";
        marketButton.AutoSize = true;
        marketButton.Enabled = false;
        openMarket.Text = "打开市场";
        openMarket.AutoSize = true;
        openMarket.Enabled = false;
        actions.Controls.Add(marketButton);
        actions.Controls.Add(openMarket);
        actions.Controls.Add(new Label {Text = "仅查询公开报价", AutoSize = true, ForeColor = Color.DimGray, Margin = new Padding(8, 7, 0, 0)});
        details.Controls.Add(actions, 0, 3);
        ConfigureText(marketText);
        marketText.BackColor = Color.FromArgb(242, 248, 244);
        marketText.Text = "选中物品后可按需查询 Steam 市场价格。\r\n最低挂单价是卖方报价；市场中位价也不代表此刻可以成交的价格。";
        details.Controls.Add(marketText, 0, 4);
        body.Controls.Add(details, 1, 0);
        layout.Controls.Add(body, 0, 2);
        Controls.Add(layout);
        Action fitFilters = delegate { FitFilterHeight(layout, filtersPanel); };
        layout.SizeChanged += delegate { fitFilters(); };
        FontChanged += delegate { fitFilters(); };

        debounce.Interval = 400;
        debounce.Tick += delegate { debounce.Stop(); Queue(null, false); };
        search.TextChanged += delegate { SearchChanged(); };
        family.SelectedIndexChanged += delegate { FamilyChanged(); };
        quality.SelectedIndexChanged += delegate { SearchChanged(); };
        stat.SelectedIndexChanged += delegate { SearchChanged(); };
        ordering.SelectedIndexChanged += delegate { SearchChanged(); };
        includeRetired.CheckedChanged += delegate { SearchChanged(); };
        part.SelectedIndexChanged += delegate { EquipmentFilterChanged(true); };
        gearType.SelectedIndexChanged += delegate { EquipmentFilterChanged(false); };
        minLevel.TextChanged += delegate { EquipmentFilterChanged(false); };
        maxLevel.TextChanged += delegate { EquipmentFilterChanged(false); };
        uniqueOnly.CheckedChanged += delegate { EquipmentFilterChanged(false); };
        materialType.SelectedIndexChanged += delegate {
            if (suppressFilterEvents) return;
            suppressFilterEvents = true;
            try {
                if (ChoiceKey(materialType) != null && family.SelectedIndex != 2) {
                    family.SelectedIndex = 2;
                    SelectKey(stat, null);
                }
                SetScopeControls();
            } finally { suppressFilterEvents = false; }
            SearchChanged();
        };
        items.SelectionChanged += delegate {
            if (replacing || items.SelectedRows.Count == 0) return;
            var row = items.SelectedRows[0].Tag as CodexItemRow;
            if (row != null && ValidItem(row.key)) { debounce.Stop(); Queue(row.key, false); }
        };
        marketButton.Click += delegate {
            if (selected != null && ValidItem(selected.key)) { debounce.Stop(); Queue(selected.key, true); }
        };
        openMarket.Click += delegate { if (marketUrl != null) OpenUrl(marketUrl); };
        sources.CellDoubleClick += delegate(object sender, DataGridViewCellEventArgs e) {
            if (e.RowIndex < 0) return;
            var row = sources.Rows[e.RowIndex].Tag as CodexSourceRow;
            if (row != null && SafeStageUrl(row.url)) OpenUrl(row.url);
        };
        worker.DoWork += delegate(object sender, DoWorkEventArgs e) {
            var request = (CodexRequest)e.Argument;
            e.Result = Tuple.Create(request, Read(request));
        };
        worker.RunWorkerCompleted += delegate(object sender, RunWorkerCompletedEventArgs e) {
            if (IsDisposed || Disposing) return;
            if (pending != null) { StartPending(); return; }
            if (runningSerial != serial) return;
            if (e.Error != null) {
                status.Text = "图鉴读取失败：" + e.Error.Message;
                marketButton.Enabled = selected != null;
                return;
            }
            var result = (Tuple<CodexRequest, CodexReport>)e.Result;
            if (result.Item1.serial != serial) return;
            Apply(result.Item2, result.Item1.market);
        };
        Shown += delegate { fitFilters(); Queue(null, false); };
        FormClosed += delegate { debounce.Stop(); debounce.Dispose(); filterTips.Dispose(); };
    }

    private Control BuildFilterPanel()
    {
        var border = new TableLayoutPanel {Dock = DockStyle.Fill, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            MinimumSize = Size.Empty, ColumnCount = 1, RowCount = 1,
            Padding = new Padding(1), Margin = Padding.Empty, BackColor = Color.FromArgb(196, 214, 205)};
        border.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        border.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        var card = new TableLayoutPanel {Dock = DockStyle.Fill, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            MinimumSize = Size.Empty, ColumnCount = 1, RowCount = 3,
            Padding = new Padding(8, 5, 8, 5), Margin = Padding.Empty, BackColor = Color.FromArgb(242, 248, 244)};
        card.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        for (int i = 0; i < 3; i++) card.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        var top = FilterRow();
        search.Width = 225;
        search.MaxLength = 120;
        top.Controls.Add(FilterField("搜索", search));
        family.DropDownStyle = ComboBoxStyle.DropDownList;
        family.Items.AddRange(new object[] {"全部", "装备", "材料"});
        family.SelectedIndex = 0;
        family.Width = 95;
        top.Controls.Add(FilterField("范围", family));
        includeRetired.Text = "显示停用";
        includeRetired.AutoSize = true;
        includeRetired.Margin = new Padding(2, 6, 12, 0);
        filterTips.SetToolTip(includeRetired, "包含本机表中标记停用的历史条目；存在图鉴记录不表示当前版本仍可掉落。");
        top.Controls.Add(includeRetired);
        var reset = new Button {Text = "重置筛选", AutoSize = true, Margin = new Padding(0, 1, 12, 1)};
        reset.Click += delegate { ResetFilters(); };
        top.Controls.Add(reset);
        top.Controls.Add(new Label {Text = "市场报价按需查询", AutoSize = true, ForeColor = Color.DimGray, Margin = new Padding(0, 7, 0, 0)});
        card.Controls.Add(top, 0, 0);
        var middle = FilterRow();
        InitializeFilter(quality, 105, "全部品质");
        InitializeFilter(part, 105, "全部部位");
        InitializeFilter(gearType, 130, "全部类型");
        InitializeFilter(materialType, 130, "全部材料");
        middle.Controls.Add(FilterField("品质", quality));
        middle.Controls.Add(FilterField("部位", part));
        middle.Controls.Add(FilterField("装备类型", gearType));
        middle.Controls.Add(FilterField("材料类别", materialType));
        card.Controls.Add(middle, 0, 1);
        var bottom = FilterRow();
        minLevel.Width = maxLevel.Width = 55;
        minLevel.MaxLength = maxLevel.MaxLength = 5;
        filterTips.SetToolTip(minLevel, "装备最低等级，留空不限。");
        filterTips.SetToolTip(maxLevel, "装备最高等级，留空不限。");
        bottom.Controls.Add(FilterField("等级从", minLevel));
        bottom.Controls.Add(FilterField("到", maxLevel));
        InitializeFilter(ordering, 100, "等级 ↑");
        ordering.Items.Clear();
        ordering.Items.AddRange(new object[] {
            new CodexFilterOption {key="level-asc",label="等级 ↑"},
            new CodexFilterOption {key="level-desc",label="等级 ↓"},
            new CodexFilterOption {key="name",label="名称"}
        });
        ordering.SelectedIndex = 0;
        bottom.Controls.Add(FilterField("排序", ordering));
        InitializeFilter(stat, 190, "不限属性");
        bottom.Controls.Add(FilterField("模板/材料属性", stat));
        filterTips.SetToolTip(stat, "按装备模板与材料属性筛选，不包含某件实物随机生成的词条。");
        uniqueOnly.Text = "仅独特";
        uniqueOnly.AutoSize = true;
        uniqueOnly.Visible = false;
        uniqueOnly.Margin = new Padding(0, 6, 0, 0);
        bottom.Controls.Add(uniqueOnly);
        card.Controls.Add(bottom, 0, 2);
        border.Controls.Add(card, 0, 0);
        return border;
    }

    private static void FitFilterHeight(TableLayoutPanel layout, TableLayoutPanel border)
    {
        var card = (TableLayoutPanel)border.Controls[0];
        int width = Math.Max(1, layout.ClientSize.Width - layout.Padding.Horizontal - border.Margin.Horizontal
            - border.Padding.Horizontal - card.Padding.Horizontal);
        int height = border.Padding.Vertical + card.Padding.Vertical;
        // Measure each flow row at its actual available width. Nested AutoSize
        // tables otherwise measure wrapping at an unconstrained narrow width.
        foreach (Control row in card.Controls)
            height += row.GetPreferredSize(new Size(width - row.Margin.Horizontal, 0)).Height + row.Margin.Vertical;
        height = Math.Max(height, 1);
        if (Math.Abs(layout.RowStyles[0].Height - height) > 0.5F) layout.RowStyles[0].Height = height;
    }

    private static FlowLayoutPanel FilterRow()
    {
        return new FlowLayoutPanel {Dock = DockStyle.Fill, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            MinimumSize = Size.Empty, WrapContents = true, Margin = Padding.Empty};
    }

    private static Control FilterField(string caption, Control input)
    {
        var field = new FlowLayoutPanel {AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            MinimumSize = Size.Empty, WrapContents = false, Margin = new Padding(0, 0, 12, 0)};
        field.Controls.Add(new Label {Text = caption, AutoSize = true, Margin = new Padding(0, 7, 5, 0)});
        input.Margin = new Padding(0, 3, 0, 3);
        field.Controls.Add(input);
        return field;
    }

    private static void InitializeFilter(ComboBox combo, int width, string emptyLabel)
    {
        combo.DropDownStyle = ComboBoxStyle.DropDownList;
        combo.Width = width;
        combo.Items.Add(new CodexFilterOption {key=null,label=emptyLabel});
        combo.SelectedIndex = 0;
    }

    private static DataGridViewTextBoxColumn Column(string text, int weight)
    {
        return new DataGridViewTextBoxColumn {HeaderText = text, FillWeight = weight, SortMode = DataGridViewColumnSortMode.NotSortable};
    }

    private static void ConfigureGrid(DataGridView grid)
    {
        grid.Dock = DockStyle.Fill;
        grid.ReadOnly = true;
        grid.AllowUserToAddRows = false;
        grid.AllowUserToDeleteRows = false;
        grid.RowHeadersVisible = false;
        grid.MultiSelect = false;
        grid.SelectionMode = DataGridViewSelectionMode.FullRowSelect;
        grid.BackgroundColor = Color.White;
        grid.BorderStyle = BorderStyle.FixedSingle;
        grid.AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill;
        grid.AutoSizeRowsMode = DataGridViewAutoSizeRowsMode.AllCellsExceptHeaders;
        grid.ColumnHeadersHeightSizeMode = DataGridViewColumnHeadersHeightSizeMode.AutoSize;
        grid.DefaultCellStyle.WrapMode = DataGridViewTriState.True;
        grid.DefaultCellStyle.Padding = new Padding(3, 3, 3, 3);
    }

    private static void ConfigureText(TextBox text)
    {
        text.Dock = DockStyle.Fill;
        text.Multiline = true;
        text.ReadOnly = true;
        text.ScrollBars = ScrollBars.Vertical;
        text.BackColor = Color.White;
        text.BorderStyle = BorderStyle.FixedSingle;
    }

    private void SearchChanged()
    {
        if (suppressFilterEvents) return;
        serial++;
        resetListScroll = true;
        pending = null;
        selected = null;
        marketButton.Enabled = openMarket.Enabled = false;
        marketUrl = null;
        status.Text = "正在搜索本地图鉴…";
        debounce.Stop();
        debounce.Start();
    }

    private static string ChoiceKey(ComboBox combo)
    {
        var choice = combo.SelectedItem as CodexFilterOption;
        return choice == null || String.IsNullOrEmpty(choice.key) ? null : choice.key;
    }

    private static void SelectKey(ComboBox combo, string key)
    {
        int index = combo.Items.Cast<CodexFilterOption>().ToList().FindIndex(o => o.key == key);
        combo.SelectedIndex = index >= 0 ? index : combo.Items.Count > 0 ? 0 : -1;
    }

    private static void FillOptions(ComboBox combo, IEnumerable<CodexFilterOption> options, string emptyLabel, bool retainMissing = false)
    {
        string selectedKey = ChoiceKey(combo);
        var selectedOption = combo.SelectedItem as CodexFilterOption;
        var choices = new List<CodexFilterOption> {new CodexFilterOption {key=null,label=emptyLabel}};
        choices.AddRange((options ?? Enumerable.Empty<CodexFilterOption>()).Where(o => o != null && !String.IsNullOrEmpty(o.key)));
        if (retainMissing && selectedKey != null && !choices.Any(o => o.key == selectedKey))
            choices.Add(new CodexFilterOption {key=selectedKey,part=selectedOption.part,
                label=(selectedOption.label ?? selectedKey).Replace("（当前无此项）", "") + "（当前无此项）"});
        combo.BeginUpdate();
        try {
            combo.Items.Clear();
            combo.Items.AddRange(choices.ToArray());
            SelectKey(combo, selectedKey);
        } finally { combo.EndUpdate(); }
    }

    private void RebuildGearTypes(bool retainMissing = false)
    {
        string selectedPart = ChoiceKey(part);
        var options = filterOptions == null ? Enumerable.Empty<CodexFilterOption>() :
            (filterOptions.gearTypes ?? new List<CodexFilterOption>()).Where(o => o != null &&
                (selectedPart == null || o.part == selectedPart));
        FillOptions(gearType, options, "全部类型", retainMissing);
    }

    private void SetScopeControls()
    {
        bool materials = family.SelectedIndex == 2;
        bool equipment = family.SelectedIndex == 1;
        bool supportsUnique = filterOptions != null && filterOptions.uniqueSupported;
        part.Enabled = gearType.Enabled = minLevel.Enabled = maxLevel.Enabled = !materials;
        materialType.Enabled = !equipment;
        uniqueOnly.Visible = supportsUnique;
        uniqueOnly.Enabled = supportsUnique && !materials;
        if (materials) {
            SelectKey(part, null);
            SelectKey(gearType, null);
            minLevel.Text = maxLevel.Text = "";
            uniqueOnly.Checked = false;
        }
        if (equipment) SelectKey(materialType, null);
        if (!supportsUnique) uniqueOnly.Checked = false;
    }

    private void FamilyChanged()
    {
        if (suppressFilterEvents) return;
        suppressFilterEvents = true;
        try {
            SelectKey(stat, null);
            if (family.SelectedIndex == 0) {
                SelectKey(part, null);
                SelectKey(gearType, null);
                SelectKey(materialType, null);
                minLevel.Text = maxLevel.Text = "";
                uniqueOnly.Checked = false;
                RebuildGearTypes();
            }
            SetScopeControls();
        }
        finally { suppressFilterEvents = false; }
        SearchChanged();
    }

    private void EquipmentFilterChanged(bool partChanged)
    {
        if (suppressFilterEvents) return;
        suppressFilterEvents = true;
        try {
            if (family.SelectedIndex != 1 && (ChoiceKey(part) != null || ChoiceKey(gearType) != null || uniqueOnly.Checked ||
                !String.IsNullOrWhiteSpace(minLevel.Text) || !String.IsNullOrWhiteSpace(maxLevel.Text))) {
                family.SelectedIndex = 1;
                SelectKey(stat, null);
            }
            if (partChanged) RebuildGearTypes();
            SetScopeControls();
        } finally { suppressFilterEvents = false; }
        SearchChanged();
    }

    private void ResetFilters()
    {
        suppressFilterEvents = true;
        try {
            search.Text = "";
            family.SelectedIndex = 0;
            SelectKey(quality, null);
            SelectKey(part, null);
            RebuildGearTypes();
            SelectKey(gearType, null);
            SelectKey(materialType, null);
            SelectKey(stat, null);
            minLevel.Text = maxLevel.Text = "";
            SelectKey(ordering, "level-asc");
            includeRetired.Checked = uniqueOnly.Checked = false;
            SetScopeControls();
        } finally { suppressFilterEvents = false; }
        SearchChanged();
    }

    private void UpdateFilterOptions(CodexReport report)
    {
        if (report.filterOptions == null) return;
        suppressFilterEvents = true;
        try {
            filterOptions = report.filterOptions;
            FillOptions(quality, filterOptions.qualities, "全部品质", true);
            FillOptions(part, filterOptions.parts, "全部部位", true);
            FillOptions(materialType, filterOptions.materialTypes, "全部材料", true);
            FillOptions(stat, filterOptions.stats, "不限属性", true);
            var normalized = report.filters;
            if (normalized != null) {
                SelectKey(quality, normalized.quality);
                SelectKey(part, normalized.part);
            }
            RebuildGearTypes(true);
            if (normalized != null) {
                SelectKey(gearType, normalized.gearType);
                SelectKey(materialType, normalized.materialType);
                SelectKey(stat, normalized.stat);
                SelectKey(ordering, normalized.sort ?? "level-asc");
                minLevel.Text = normalized.minLevel.HasValue ? normalized.minLevel.Value.ToString(CultureInfo.InvariantCulture) : "";
                maxLevel.Text = normalized.maxLevel.HasValue ? normalized.maxLevel.Value.ToString(CultureInfo.InvariantCulture) : "";
                uniqueOnly.Checked = normalized.uniqueOnly;
                includeRetired.Checked = normalized.includeRetired;
            }
            SetScopeControls();
            string range = filterOptions.minLevel.HasValue && filterOptions.maxLevel.HasValue ?
                " 本机装备等级范围 " + filterOptions.minLevel + "–" + filterOptions.maxLevel + "。" : "";
            filterTips.SetToolTip(minLevel, "装备最低等级，留空不限。" + range);
            filterTips.SetToolTip(maxLevel, "装备最高等级，留空不限。" + range);
        } finally { suppressFilterEvents = false; }
    }

    private static bool ReadLevel(TextBox input, out int? level)
    {
        level = null;
        string text = input.Text.Trim();
        if (text.Length == 0) return true;
        int parsed;
        if (!Int32.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out parsed) || parsed < 1 || parsed > 10000)
            return false;
        level = parsed;
        return true;
    }

    private void Queue(string key, bool quote)
    {
        int? lower, upper;
        bool validLower = ReadLevel(minLevel, out lower), validUpper = ReadLevel(maxLevel, out upper);
        minLevel.BackColor = validLower ? SystemColors.Window : Color.MistyRose;
        maxLevel.BackColor = validUpper ? SystemColors.Window : Color.MistyRose;
        if (!validLower || !validUpper || lower.HasValue && upper.HasValue && lower.Value > upper.Value) {
            status.Text = !validLower || !validUpper ? "等级请输入 1–10000 的整数，留空表示不限。" : "最低等级不能高于最高等级，请调整范围。";
            return;
        }
        pending = new CodexRequest {serial = ++serial, search = search.Text.Trim(), item = key, market = quote,
            family = family.SelectedIndex == 1 ? "equipment" : family.SelectedIndex == 2 ? "material" : "all",
            gameDirectory = gameDirectory(), filters = new CodexFilters {
                quality=ChoiceKey(quality), part=ChoiceKey(part), gearType=ChoiceKey(gearType), materialType=ChoiceKey(materialType),
                stat=ChoiceKey(stat), minLevel=lower, maxLevel=upper, sort=ChoiceKey(ordering) ?? "level-asc",
                uniqueOnly=filterOptions != null && filterOptions.uniqueSupported && family.SelectedIndex != 2 && uniqueOnly.Checked,
                includeRetired=includeRetired.Checked
            }};
        marketButton.Enabled = openMarket.Enabled = false;
        marketUrl = null;
        marketText.Text = quote ? "正在查询所选物品的 Steam 公开报价…" : "点击“查市场价”查询当前物品；搜索和浏览不会自动查价。";
        status.Text = quote ? "正在查询市场…" : "正在读取本地图鉴…";
        StartPending();
    }

    private void StartPending()
    {
        if (worker.IsBusy || pending == null) return;
        var request = pending;
        pending = null;
        runningSerial = request.serial;
        worker.RunWorkerAsync(request);
    }

    private static bool ValidItem(string key)
    {
        return !String.IsNullOrEmpty(key) && key.Length < 25 && key.All(c => c >= '0' && c <= '9');
    }

    private void Apply(CodexReport report, bool requestedMarket)
    {
        if (report == null || !report.ok) {
            status.Text = report == null ? "未收到可用的图鉴数据" : report.message ?? "图鉴暂不可用";
            marketText.Text = requestedMarket ? "本次未获得有效报价，请稍后重试。" : marketText.Text;
            marketButton.Enabled = selected != null;
            return;
        }
        var rows = (report.items ?? new List<CodexItemRow>()).Where(r => r != null && ValidItem(r.key)).ToList();
        UpdateFilterOptions(report);
        status.Text = "本地图鉴 v" + (report.version ?? "待核实") + " · 匹配 " + (report.total ?? rows.Count) + " 件" +
            (rows.Count < (report.total ?? rows.Count) ? "（显示前 " + rows.Count + " 件，请缩小搜索范围）" : "") +
            (report.sourceCount.HasValue ? " · 来源 " + report.sourceCount.Value + " 条" : "");
        replacing = true;
        try {
            int first = resetListScroll ? 0 : Math.Max(0, items.FirstDisplayedScrollingRowIndex);
            items.Rows.Clear();
            foreach (var row in rows) {
                int index = items.Rows.Add(row.name, row.level.HasValue ? row.level.Value.ToString(CultureInfo.InvariantCulture) : "—", row.quality, row.type);
                items.Rows[index].Tag = row;
            }
            selected = report.selectedItem;
            items.ClearSelection();
            if (selected != null) foreach (DataGridViewRow row in items.Rows)
                if (((CodexItemRow)row.Tag).key == selected.key) { row.Selected = true; break; }
            if (first < items.RowCount) items.FirstDisplayedScrollingRowIndex = first;
            resetListScroll = false;
        } finally { replacing = false; }
        sources.Rows.Clear();
        if (selected == null) {
            itemTitle.Text = rows.Count == 0 ? "未找到匹配物品" : "选择物品查看详情";
            description.Text = "";
            marketButton.Enabled = false;
            return;
        }
        itemTitle.Text = String.Join(" · ", new[] {selected.name, selected.level.HasValue ? "Lv." + selected.level.Value : null,
            selected.quality, selected.type}.Where(s => !String.IsNullOrWhiteSpace(s)).ToArray());
        var parts = new List<string>();
        if (!String.IsNullOrWhiteSpace(selected.description)) parts.Add(selected.description);
        parts.AddRange((selected.stats ?? new List<string>()).Where(s => !String.IsNullOrWhiteSpace(s)));
        description.Text = parts.Count == 0 ? "本机物品表暂未提供说明。" : String.Join(Environment.NewLine, parts);
        foreach (var row in selected.sources ?? new List<CodexSourceRow>()) {
            if (row == null) continue;
            int index = sources.Rows.Add(row.name, row.details);
            sources.Rows[index].Tag = row;
            sources.Rows[index].Cells[0].ToolTipText = SafeStageUrl(row.url) ? "双击查看 TBH Index 关卡来源" : "此来源暂无已核实的关卡链接";
        }
        if (sources.RowCount == 0) sources.Rows.Add("暂无已核实来源", "本地目录未收录可确认的掉落路径。");
        sources.ClearSelection();
        marketButton.Enabled = ValidItem(selected.key);
        if (requestedMarket) ShowMarket(report.market);
    }

    private static string Value(string text) { return String.IsNullOrWhiteSpace(text) ? "未提供" : text; }

    private void ShowMarket(CodexMarketQuote quote)
    {
        if (quote == null) { marketText.Text = "未返回有效的市场报价，不能视为价格为零。"; return; }
        var lines = new List<string>();
        bool exact = quote.confidence == "exact";
        if (exact && quote.status == "ok") {
            lines.Add("币种：" + Value(quote.currency) + "    报价时间：" + QuoteTime(quote.observedAt));
            lines.Add("最低挂单价：" + Value(quote.lowestPrice) + "（卖方挂单，并非成交价）");
            lines.Add("市场中位价：" + Value(quote.medianPrice) + "（统计参考，不等于实时成交价）");
            lines.Add("在售量：" + Value(quote.listingCount) + "    近期成交量：" + Value(quote.volume));
        } else lines.Add(quote.status == "candidates" || quote.status == "not-found"
            ? "未能唯一精确匹配市场物品，暂不展示价格。" : "本次未获得可用报价。");
        if (!String.IsNullOrWhiteSpace(quote.message)) lines.Add(quote.message);
        if (!String.IsNullOrWhiteSpace(quote.source)) lines.Add("报价来源：" + quote.source);
        var candidates = (quote.candidates ?? new List<CodexMarketCandidate>()).Where(c => c != null).Take(8).ToList();
        if (candidates.Count > 0) lines.Add("候选名称：" + String.Join("；", candidates.Select(c => c.name ?? c.marketHashName).Where(s => !String.IsNullOrWhiteSpace(s)).ToArray()));
        marketText.Text = String.Join(Environment.NewLine, lines);
        bool searchPage;
        marketUrl = SafeMarketUrl(quote.marketUrl, exact, out searchPage) ? quote.marketUrl : null;
        openMarket.Text = searchPage ? "打开市场搜索" : "打开市场";
        openMarket.Enabled = marketUrl != null;
    }

    private static string QuoteTime(string text)
    {
        DateTimeOffset parsed;
        return DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.None, out parsed)
            ? parsed.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss zzz") : Value(text);
    }

    private static bool SafeStageUrl(string value)
    {
        Uri uri;
        return Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.Scheme == "https" && uri.IsDefaultPort &&
            uri.Host == "tbhindex.com" && String.IsNullOrEmpty(uri.UserInfo) && uri.AbsolutePath == "/zh/wiki/stages";
    }

    private static bool SafeMarketUrl(string value, bool exact, out bool searchPage)
    {
        searchPage = false;
        Uri uri;
        if (!Uri.TryCreate(value, UriKind.Absolute, out uri) || uri.Scheme != "https" || !uri.IsDefaultPort ||
            uri.Host != "steamcommunity.com" || !String.IsNullOrEmpty(uri.UserInfo)) return false;
        if (exact && uri.AbsolutePath.StartsWith("/market/listings/3678970/", StringComparison.Ordinal) &&
            uri.AbsolutePath.Length > "/market/listings/3678970/".Length) return true;
        if (uri.AbsolutePath != "/market/search" && uri.AbsolutePath != "/market/search/") return false;
        var appIds = uri.Query.TrimStart('?').Split('&').Select(part => part.Split(new[] {'='}, 2))
            .Where(parts => parts.Length == 2 && Uri.UnescapeDataString(parts[0]) == "appid")
            .Select(parts => Uri.UnescapeDataString(parts[1])).ToList();
        searchPage = appIds.Count == 1 && appIds[0] == "3678970";
        return searchPage;
    }

    private void OpenUrl(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) {UseShellExecute = true}); }
        catch (Win32Exception) { status.Text = "未能打开浏览器，请检查默认浏览器设置。"; }
    }

    // Windows CommandLineToArgvW/CRT quoting; arguments never pass through cmd.exe.
    private static string QuoteArgument(string value)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value ?? "") {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') { result.Append('\\', slashes * 2 + 1); result.Append(c); }
            else { result.Append('\\', slashes); result.Append(c); }
            slashes = 0;
        }
        result.Append('\\', slashes * 2);
        return result.Append('"').ToString();
    }

    private static CodexReport Read(CodexRequest request)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        if (!File.Exists(Path.Combine(root, "codex-cli.cjs"))) throw new FileNotFoundException("缺少 codex-cli.cjs，请使用完整版本的助手。");
        string node = Path.Combine(root, "runtime", "node.exe");
        if (!File.Exists(node)) node = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
        string args = "codex-cli.cjs --family " + request.family + " --search " + QuoteArgument(request.search);
        var filters = request.filters;
        if (filters != null) {
            if (!String.IsNullOrEmpty(filters.quality)) args += " --quality " + QuoteArgument(filters.quality);
            if (!String.IsNullOrEmpty(filters.part)) args += " --part " + QuoteArgument(filters.part);
            if (!String.IsNullOrEmpty(filters.gearType)) args += " --gear-type " + QuoteArgument(filters.gearType);
            if (!String.IsNullOrEmpty(filters.materialType)) args += " --material-type " + QuoteArgument(filters.materialType);
            if (!String.IsNullOrEmpty(filters.stat)) args += " --stat " + QuoteArgument(filters.stat);
            if (filters.minLevel.HasValue) args += " --min-level " + filters.minLevel.Value.ToString(CultureInfo.InvariantCulture);
            if (filters.maxLevel.HasValue) args += " --max-level " + filters.maxLevel.Value.ToString(CultureInfo.InvariantCulture);
            args += " --sort " + QuoteArgument(filters.sort ?? "level-asc");
            if (filters.uniqueOnly) args += " --unique-only";
            if (filters.includeRetired) args += " --include-retired";
        }
        if (ValidItem(request.item)) args += " --item " + request.item;
        if (request.market) args += " --market";
        var start = new ProcessStartInfo {FileName = File.Exists(node) ? node : "node.exe", Arguments = args,
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8};
        if (!String.IsNullOrEmpty(request.gameDirectory)) start.EnvironmentVariables["TBH_GAME_DIR"] = request.gameDirectory;
        using (var process = new Process {StartInfo = start}) {
            var output = new StringBuilder();
            process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) output.AppendLine(e.Data); };
            process.ErrorDataReceived += delegate { };
            process.Start();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            if (!process.WaitForExit(90000)) { process.Kill(); process.WaitForExit(); throw new TimeoutException("查询超时，请稍后重试。"); }
            process.WaitForExit();
            try { return new JavaScriptSerializer {MaxJsonLength = 8 * 1024 * 1024}.Deserialize<CodexReport>(output.ToString()); }
            catch (ArgumentException) { throw new InvalidDataException("图鉴返回内容无法解析。"); }
            catch (InvalidOperationException) { throw new InvalidDataException("图鉴返回结构不受支持。"); }
        }
    }
}
