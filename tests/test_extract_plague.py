import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from extract_plague import chest_record, item_targets, parse_boosts


def item(key, kind="MATERIAL", grade="IMMORTAL", content="", synthesis="Material"):
    return {"ItemKey": key, "ITEMTYPE": kind, "GRADE": grade,
            "CONTENTTYPE": content, "ItemSynthesisType": synthesis}


class PlagueExtractionTests(unittest.TestCase):
    def test_tooltip_percent_is_preserved_as_relative_increase_and_new_stays_unknown(self):
        boosts = parse_boosts("<color=#fff>装备获取概率</color>\n• 不朽: 提高219%\n"
                              "材料获取概率\n• 神圣: 新增\n污染物品获取概率\n"
                              "• 稀有以上 遗物盒: 提高42.1%\n• 不朽果实: 新增")
        self.assertEqual(boosts["gear:IMMORTAL"]["percent"], 219)
        self.assertEqual(boosts["material:DIVINE"]["kind"], "new")
        self.assertIsNone(boosts["material:DIVINE"]["percent"])
        self.assertEqual(boosts["plague:reliquary"]["percent"], 42.1)
        self.assertEqual(boosts["plague:fruit"]["label"], "不朽果实")

    def test_material_category_excludes_currency_and_plague_items(self):
        self.assertEqual(item_targets(item("114001")), ["material:IMMORTAL"])
        self.assertEqual(item_targets(item("160005", synthesis="")), [])
        self.assertEqual(item_targets(item("161003", content="PLAGUE", synthesis="")), ["plague:reliquary"])
        self.assertEqual(item_targets(item("162003", content="PLAGUE", synthesis="")), ["plague:relic"])
        self.assertEqual(item_targets(item("150103", content="PLAGUE")), ["plague:fruit"])

    def test_conditional_weights_and_unselected_rewards_stay_in_the_denominator(self):
        items = {"box": {"DropKey": "drop", "DropCooldown": "240"},
                 "gem": item("gem"), "coin": item("coin", synthesis=""),
                 "gear": item("gear", "GEAR")}
        rows = [dict(DropType="EachDropOneWeight_DLCVariant", REWARDTYPE="ITEM",
                     RewardKey=key, HeroKeyCondition=hero, EventKey=event, Weight=str(weight))
                for key, hero, event, weight in [("gem", "0", "", 10), ("coin", "0", "", 90),
                                               ("gear", "501", "", 20), ("coin", "0", "50001", 5)]]
        box = chest_record("box", "600", items, {"drop": rows}, {})
        self.assertFalse(box["probabilityVerified"])
        self.assertEqual(box["dropCooldownSeconds"], 240)
        base, dlc, event = box["weightGroups"]
        self.assertEqual(base["totalWeight"], 100)
        self.assertEqual(base["targetWeights"], {"material:IMMORTAL": 10})
        self.assertEqual(dlc["heroKeyCondition"], 501)
        self.assertEqual(event["eventKey"], "50001")

    def test_mixed_group_is_unknown_without_assuming_uniform_inner_weights(self):
        items = {"box": {"DropKey": "drop", "DropCooldown": "360"},
                 "g1": item("g1", "GEAR", "IMMORTAL"), "g2": item("g2", "GEAR", "COSMIC")}
        rows = [dict(DropType="EachDropOneWeight_DLCVariant", REWARDTYPE="ITEMGROUP",
                     RewardKey="mixed", HeroKeyCondition="0", EventKey="", Weight="7")]
        box = chest_record("box", "20000", items, {"drop": rows}, {"mixed": [{"ItemKey": "g1"}, {"ItemKey": "g2"}]})
        self.assertEqual(box["unknownRewardGroups"], ["ITEMGROUP:mixed"])
        self.assertEqual(box["weightGroups"][0]["totalWeight"], 7)
        self.assertEqual(box["weightGroups"][0]["targetWeights"], {})


if __name__ == "__main__":
    unittest.main()
