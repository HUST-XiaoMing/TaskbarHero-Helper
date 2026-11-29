import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from extract_codex import SourceIndex, add_stage_sources, material_stats, filter_fields


def item(kind, drop=""):
    return {"ITEMTYPE": kind, "DropKey": drop}


def reward(key, kind="ITEM", rule="EachDropOneWeight", hero="", event="", weight="10"):
    return {"RewardKey": key, "REWARDTYPE": kind, "DropType": rule,
            "HeroKeyCondition": hero, "EventKey": event, "Weight": weight}


class CodexExtractionTests(unittest.TestCase):
    def test_nested_boxes_keep_first_clear_hero_event_and_opening_steps(self):
        index = SourceIndex({"gear": item("GEAR"), "boxA": item("STAGEBOX", "A"), "boxB": item("STAGEBOX", "B")},
            {"first": [reward("boxA", rule="SelectOneByClass", hero="101")],
             "A": [reward("boxB", event="50001")], "B": [reward("gear")]}, {})
        index.walk_drop("first", {"kind": "first-clear", "stageKey": "1101"},
                        conditions=({"kind": "first-clear-only"},))
        source = index.sources[next(iter(index.item_sources["gear"]))]
        self.assertEqual([s["itemKey"] for s in source["chain"] if s["kind"] == "open-box"], ["boxA", "boxB"])
        self.assertEqual([c["kind"] for c in source["conditions"]], ["first-clear-only", "hero-condition", "event"])
        self.assertTrue(source["random"])

    def test_group_members_share_one_source_without_invented_inner_probabilities(self):
        index = SourceIndex({"a": item("GEAR"), "b": item("GEAR")}, {"drop": [reward("g", "ITEMGROUP")]},
                            {"g": [{"ItemKey": "a"}, {"ItemKey": "b"}]})
        context = {"stageKey": "1101", "kind": "monster-box"}
        index.walk_drop("drop", context)
        index.walk_drop("drop", context)
        self.assertEqual(index.item_sources["a"], index.item_sources["b"])
        self.assertEqual(len(index.sources), 1)
        self.assertNotIn("probability", next(iter(index.sources.values())))

    def test_stage_entry_cost_is_not_a_drop_source(self):
        index = SourceIndex({"box": item("STAGEBOX", "drop"), "gem": item("MATERIAL"), "soulstone": item("MATERIAL")},
                            {"drop": [reward("gem")]}, {})
        add_stage_sources(index, {"1110": {"BossDropItemKey": "box", "BossDropItemRateM": "",
            "SoulstoneItemKey": "soulstone", "SoulstoneAmount": "1"}}, {})
        self.assertEqual(len(index.item_sources["gem"]), 1)
        self.assertEqual(index.item_sources["soulstone"], set())
        source = index.sources[next(iter(index.item_sources["gem"]))]
        self.assertEqual(source["kind"], "boss-box")
        self.assertIsNone(source["baseRateM"])

    def test_event_stage_ticket_and_unlock_requirements_are_preserved(self):
        index = SourceIndex({"box": item("STAGEBOX", "drop"), "gem": item("MATERIAL")}, {"drop": [reward("gem")]}, {})
        add_stage_sources(index, {"2901": {"MonsterDropItemKey": "box", "MonsterDropItemRateM": "76900"}},
            {"2901": {"EventKey": "50001", "UnlockStageKey": "2310", "EntryTicketItemKey": "170101", "EntryTicketAmount": "1"}})
        source = index.sources[next(iter(index.item_sources["gem"]))]
        self.assertEqual(source["conditions"][0]["ticketKey"], "170101")
        self.assertEqual(source["conditions"][0]["unlockStageKey"], "2310")

    def test_cycles_and_missing_groups_are_reported_without_phantom_sources(self):
        index = SourceIndex({"box": item("STAGEBOX", "loop"), "gem": item("MATERIAL")},
            {"loop": [reward("box"), reward("unknown", "ITEMGROUP"), reward("gem", weight="0")]}, {})
        index.walk_item("box", {"kind": "independent-box"})
        self.assertEqual(index.item_sources["gem"], set())
        self.assertIn("cycle:item:box", index.unresolved)
        self.assertIn("group:unknown", index.unresolved)

    def test_material_ranges_only_use_the_allowed_tiers(self):
        result = material_stats({"StatModGroupKey": "group"},
            {"group": [{"GearGroup": "WEAPON", "StatModKey": "stat", "MinTier": "2", "MaxTier": "3"}]},
            {"stat": [{"Tier": str(t), "STATTYPE": "AttackDamage", "MODTYPE": "FLAT", "MinValue": str(t*10), "MaxValue": str(t*10+5)}
                      for t in range(1, 5)]})
        self.assertEqual(result[0]["min"], 20)
        self.assertEqual(result[0]["max"], 35)
        self.assertEqual(result[0]["gearGroup"], "WEAPON")

    def test_material_filters_keep_every_real_category_and_prefer_game_labels(self):
        lookup = {"UI_ItemTooltip_InscriptionMaterial": "本机铭刻材料"}.get
        expected = {"DECORATION": "装饰材料", "ENGRAVING": "雕刻材料", "INSCRIPTION": "本机铭刻材料",
                    "CRAFTING": "制作材料", "OFFERING": "供奉材料", "SOULSTONE": "灵魂石",
                    "EVENTTICKET": "活动门票", "ETC": "其他材料", "FUTURE_CATEGORY": "FUTURE_CATEGORY"}
        for kind, label in expected.items():
            with self.subTest(kind=kind):
                record = filter_fields({"ITEMTYPE": "MATERIAL"}, {"MATERIALTYPE": kind}, lookup)
                self.assertEqual(record["materialType"], kind)
                self.assertEqual(record["materialTypeLabel"], label)
        missing = filter_fields({"ITEMTYPE": "MATERIAL"}, {}, lookup)
        self.assertIsNone(missing["materialType"])
        self.assertIsNone(missing["materialTypeLabel"])

    def test_equipment_filter_labels_cover_slots_and_relic_colors_without_rewriting_enums(self):
        lookup = {"ItemParts_MAIN_WEAPON": "主武器", "GearType_SWORD": "剑", "GearType_HELMET": "头盔",
                  "GearType_RELIQUARY": "圣物匣", "Relic_Yellow": "金色圣物"}.get
        for part, kind, slot_label, type_label in [("MAIN_WEAPON", "SWORD", "主武器", "剑"),
                ("HELMET", "HELMET", "头盔", "头盔"), ("RELIQUARY", "RELIQUARY", "圣物匣", "圣物匣"),
                ("RELIC", "RELIC_YELLOW", "圣物", "金色圣物"), ("FUTURE_SLOT", "FUTURE_TYPE", "FUTURE_SLOT", "FUTURE_TYPE")]:
            original = {"ITEMTYPE": "GEAR", "PARTS": part, "GEARTYPE": kind}
            with self.subTest(part=part):
                record = filter_fields(original, {}, lookup)
                self.assertEqual(record["partLabel"], slot_label)
                self.assertEqual(record["gearTypeLabel"], type_label)
                self.assertEqual(original["PARTS"], part)
                self.assertEqual(original["GEARTYPE"], kind)
                self.assertIsNone(record["materialTypeLabel"])

    def test_uniqueness_is_unknown_without_an_explicit_boolean_even_with_unique_effects(self):
        base = {"ITEMTYPE": "GEAR", "PARTS": "MAIN_WEAPON", "GEARTYPE": "SWORD", "UniqueModKey": "10001"}
        self.assertIsNone(filter_fields(base, {}, lambda _: None)["isUnique"])
        for value, expected in [("true", True), ("false", False), ("", None), ("unknown", None)]:
            self.assertIs(filter_fields({**base, "IsUnique": value}, {}, lambda _: None)["isUnique"], expected)


if __name__ == "__main__":
    unittest.main()
