"""Build a local equipment/material codex with traceable, conditional acquisition paths."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

from game_assets import ROOT, localization_files, read_table, source_stamps, string_lookup
from extract_gear import gear_record
from extract_stages import DIFFICULTIES


def boolean(value):
    return True if str(value).lower() == "true" else False if str(value).lower() == "false" else None


def plain(value):
    return re.sub(r"<[^>]*>", "", (value or "").replace("<br>", "\n"))


def filter_fields(item, material, local):
    """Preserve real table enums and only use explicit uniqueness flags, when present."""
    result = {"isUnique": boolean(item.get("IsUnique")), "materialTypeLabel": None}
    if item["ITEMTYPE"] == "GEAR":
        part, gear_type = item.get("PARTS"), item.get("GEARTYPE")
        result["partLabel"] = (local("ItemParts_" + part) or local("GearType_" + part)
                               or {"RELIC": "圣物"}.get(part) or part) if part else None
        result["gearTypeLabel"] = local("GearType_" + gear_type) if gear_type else None
        if not result["gearTypeLabel"] and gear_type and gear_type.startswith("RELIC_"):
            result["gearTypeLabel"] = local("Relic_" + gear_type.removeprefix("RELIC_").title())
        result["gearTypeLabel"] = result["gearTypeLabel"] or gear_type
    elif item["ITEMTYPE"] == "MATERIAL":
        kind = material.get("MATERIALTYPE") or None
        labels = {
            "DECORATION": ("UI_ItemTooltip_DecorationMaterial", "装饰材料"),
            "ENGRAVING": ("UI_ItemTooltip_EngravingMaterial", "雕刻材料"),
            "INSCRIPTION": ("UI_ItemTooltip_InscriptionMaterial", "铭刻材料"),
            "CRAFTING": ("UI_ItemTooltip_CraftingMaterial", "制作材料"),
            "OFFERING": ("UI_ItemTooltip_OfferingMaterial", "供奉材料"),
            "SOULSTONE": ("UI_ItemTooltip_SoulstoneMaterial", "灵魂石"),
            "EVENTTICKET": (None, "活动门票"), "ETC": (None, "其他材料")}
        label_key, fallback = labels.get(kind, (None, kind))
        result["materialType"] = kind
        result["materialTypeLabel"] = (local(label_key) if label_key else None) or fallback
    return result


class SourceIndex:
    """Invert weighted drop membership without claiming runtime probabilities."""

    def __init__(self, items, drops, groups):
        self.items, self.drops, self.groups = items, drops, groups
        self.sources = {}
        self.item_sources = {key: set() for key, item in items.items() if item["ITEMTYPE"] in ("GEAR", "MATERIAL")}
        self.reached_boxes = set()
        self.unresolved = set()

    def add(self, item_key, context, chain, conditions):
        source = {**context, "chain": chain, "conditions": conditions,
                  "conditional": bool(conditions), "random": any(step.get("kind") in ("drop", "item-group") for step in chain)}
        encoded = json.dumps(source, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        key = "s" + hashlib.sha256(encoded.encode("utf-8")).hexdigest()[:20]
        if key in self.sources and self.sources[key] != source:
            raise ValueError("Source key collision")
        self.sources[key] = source
        self.item_sources[item_key].add(key)

    def walk_item(self, item_key, context, chain=(), conditions=(), seen=()):
        item = self.items.get(item_key)
        if item is None:
            self.unresolved.add("item:" + item_key)
            return
        if item_key in self.item_sources:
            self.add(item_key, context, list(chain), list(conditions))
        if item.get("DropKey"):
            token = "item:" + item_key
            if token in seen or len(seen) >= 20:
                self.unresolved.add("cycle:" + token)
                return
            self.reached_boxes.add(item_key)
            box_step = {"kind": "open-box", "itemKey": item_key, "dropKey": item["DropKey"]}
            self.walk_drop(item["DropKey"], context, (*chain, box_step), conditions, (*seen, token))

    def walk_drop(self, drop_key, context, chain=(), conditions=(), seen=()):
        token = "drop:" + drop_key
        if token in seen or len(seen) >= 20:
            self.unresolved.add("cycle:" + token)
            return
        rows = self.drops.get(drop_key)
        if rows is None:
            self.unresolved.add(token)
            return
        for row in rows:
            weight = int(row.get("Weight") or 0)
            if weight <= 0:
                continue
            branch_conditions = list(conditions)
            hero = int(row.get("HeroKeyCondition") or 0)
            if hero:
                branch_conditions.append({"kind": "hero-condition", "heroKey": hero,
                    "rule": row["DropType"]})
            if row.get("EventKey"):
                branch_conditions.append({"kind": "event", "eventKey": row["EventKey"]})
            step = {"kind": "drop", "dropKey": drop_key, "rule": row["DropType"],
                "rewardType": row["REWARDTYPE"], "rewardKey": row["RewardKey"], "weight": weight}
            branch = (*chain, step)
            if row["REWARDTYPE"] == "ITEM":
                self.walk_item(row["RewardKey"], context, branch, branch_conditions, (*seen, token))
            elif row["REWARDTYPE"] == "ITEMGROUP":
                group = self.groups.get(row["RewardKey"])
                if group is None:
                    self.unresolved.add("group:" + row["RewardKey"])
                    continue
                group_step = {"kind": "item-group", "groupKey": row["RewardKey"]}
                for member in group:
                    self.walk_item(member["ItemKey"], context, (*branch, group_step), branch_conditions, (*seen, token))
            else:
                self.unresolved.add("reward-type:" + row["REWARDTYPE"])


def stage_label(stage, local):
    difficulty = DIFFICULTIES.get(stage["STAGEDIFFICULITY"], stage["STAGEDIFFICULITY"])
    name = local(stage["StageNameKey"]) or stage["StageNameKey"]
    if stage["STAGETYPE"] == "PLAGUE":
        return f"{difficulty}瘟疫之地 · 强度 {stage['StageNo']}"
    if stage["STAGETYPE"] == "CONTAMINACTBOSS":
        return f"{difficulty} {stage['Act']}-10 · 污染幕首领 · {name}"
    if stage["STAGETYPE"] == "EVENT":
        return f"{difficulty} · {name}（活动）"
    return f"{difficulty} {stage['Act']}-{stage['StageNo']} · {name}"


def add_stage_sources(index, stages, event_stages):
    for key, stage in stages.items():
        conditions = []
        event = event_stages.get(key)
        if event:
            conditions.append({"kind": "event-stage", "eventKey": event["EventKey"],
                "unlockStageKey": event["UnlockStageKey"], "ticketKey": event["EntryTicketItemKey"],
                "ticketAmount": int(event["EntryTicketAmount"])})
        for kind, column, rate_column in (("monster-box", "MonsterDropItemKey", "MonsterDropItemRateM"),
                                        ("boss-box", "BossDropItemKey", "BossDropItemRateM")):
            box_key = stage.get(column)
            rate = stage.get(rate_column)
            if box_key and rate != "0":
                box = index.items.get(box_key, {})
                context = {"stageKey": key, "kind": kind, "boxKey": box_key,
                           "dropKey": box.get("DropKey"), "baseRateM": int(rate) if rate else None}
                index.walk_item(box_key, context, conditions=conditions)
        if stage.get("FirstClearDropKey"):
            drop_key = stage["FirstClearDropKey"]
            index.walk_drop(drop_key, {"stageKey": key, "kind": "first-clear", "boxKey": None, "dropKey": drop_key},
                            conditions=(*conditions, {"kind": "first-clear-only"}))
        # SoulstoneItemKey / SoulstoneAmount are entry costs, not reward sources.


def material_stats(material, groups, mods):
    result = []
    for choice in groups.get(material.get("StatModGroupKey"), []):
        lower, upper = int(choice["MinTier"]), int(choice["MaxTier"])
        levels = [r for r in mods.get(choice["StatModKey"], []) if lower <= int(r["Tier"]) <= upper]
        if not levels:
            continue
        identities = {(r["STATTYPE"], r["MODTYPE"]) for r in levels}
        if len(identities) != 1:
            continue
        stat, mod = identities.pop()
        result.append({"gearGroup": choice["GearGroup"], "stat": stat, "mod": mod,
            "min": min(int(r["MinValue"]) for r in levels), "max": max(int(r["MaxValue"]) for r in levels),
            "minTier": lower, "maxTier": upper})
    return result


def read_game_codex(game_dir):
    game_dir = game_dir.resolve()
    game_data = game_dir / "TaskBarHero_Data"
    source = game_data / "sharedassets0.assets"
    version_file = game_dir / "Version.txt"
    shared, zh = localization_files(game_data)
    english_file = next(iter(sorted(shared.parent.glob("*english*(en-us)*.bundle"))), None)
    files = [version_file, source, shared, zh, *([english_file] if english_file else [])]
    stamps = source_stamps(game_dir, files)
    local = string_lookup(shared, zh)
    english = string_lookup(shared, english_file) if english_file else lambda _: None
    blob = source.read_bytes()
    hashes = {}
    table = lambda name, key, grouped=False: read_table(blob, name, key, hashes, grouped=grouped)
    item_rows = table("ItemInfoData", "ItemKey")
    stages = table("StageInfoData", "StageKey")
    drops = table("DropInfoData", "DropKey", True)
    groups = table("ItemGroupInfoData", "ItemGroupKey", True)
    gear_rows = table("GearInfoData", "GearKey")
    gear_types = table("GearTypeInfoData", "GearType")
    materials = table("MaterialInfoData", "ItemKey")
    stat_groups = table("StatModGroupInfoData", "StatModGroupKey", True)
    mods = table("StatModInfoData", "StatModKey", True)
    event_stages = table("EventStageInfoData", "StageKey")
    events = table("EventPeriodInfoData", "EventKey")
    index = SourceIndex(item_rows, drops, groups)
    add_stage_sources(index, stages, event_stages)
    for key, recipe in table("CraftingRecipeInfoData", "CraftingRecipeKey").items():
        if recipe["DropKey"]:
            context = {"stageKey": None, "kind": "crafting", "boxKey": None, "dropKey": recipe["DropKey"],
                "recipeKey": key, "recipeTier": int(recipe["RecipeTier"]), "recipeType": recipe["ItemCraftingType"],
                "materials": recipe["Material"]}
            index.walk_drop(recipe["DropKey"], context, conditions=({"kind": "recipe", "recipeKey": key},))
    for key, recipe in table("SynthesisDropInfoData", "SynthesisDropKey").items():
        if recipe["DropKey"]:
            context = {"stageKey": None, "kind": "synthesis", "boxKey": None, "dropKey": recipe["DropKey"],
                "recipeKey": key, "recipeTier": int(recipe["RecipeTier"]), "recipeType": recipe["ItemSynthesisType"],
                "resultLevel": int(recipe["ItemLevel"]), "resultGrade": recipe["GRADE"]}
            index.walk_drop(recipe["DropKey"], context, conditions=({"kind": "synthesis-result-pool"},))
    for key, recipe in table("CubeSubRecipeInfoData", "CubeSubRecipeKey").items():
        if recipe["DropKey"]:
            context = {"stageKey": None, "kind": "cube-recipe", "boxKey": None, "dropKey": recipe["DropKey"],
                "recipeKey": key, "recipeTier": int(recipe["RecipeTier"]) if recipe["RecipeTier"] else None, "recipeType": recipe["RECIPETYPE"],
                "materials": recipe["Material"], "name": local(recipe["SubRecipeNameStringKey"]) or recipe["SubRecipeNameStringKey"]}
            index.walk_drop(recipe["DropKey"], context, conditions=({"kind": "recipe", "recipeKey": key},))
    for key, item in item_rows.items():
        if item["DropKey"] and key not in index.reached_boxes:
            index.walk_item(key, {"stageKey": None, "kind": "independent-box", "boxKey": key,
                "dropKey": item["DropKey"]}, conditions=({"kind": "box-entry-unverified"},))
    result = []
    for key, item in item_rows.items():
        if item["ITEMTYPE"] not in ("GEAR", "MATERIAL"):
            continue
        record = {"key": key, "name": local(item["NameKey"]) or item["NameKey"] or "物品 " + key,
            "englishName": english(item["NameKey"]), "type": item["ITEMTYPE"],
            "family": "equipment" if item["ITEMTYPE"] == "GEAR" else "material", "grade": item["GRADE"],
            "gradeLabel": local("Grade_" + item["GRADE"]) or item["GRADE"],
            "englishGradeLabel": english("Grade_" + item["GRADE"]),
            "level": int(item["Level"]) if item["Level"] else None,
            "description": plain(local(item["DescriptionKey"])), "contentType": item["CONTENTTYPE"] or None,
            "retired": boolean(item["IsDeletedInServer"]) is True,
            "isSteamItem": boolean(item["IsSteamItem"]),
            "canExchangeMarketable": boolean(item["IsCanExchangeMarketable"]),
            "temporarilyUnmarketable": boolean(item["IsTempMarketableFalse"]),
            "tradeable": False if boolean(item["IsTempMarketableFalse"]) is True else None,
            "marketName": None, "stats": [], "materialStats": [], "uniqueMods": [],
            "sourceIds": sorted(index.item_sources[key])}
        if item["ITEMTYPE"] == "GEAR":
            gear = gear_record(item, gear_rows.get(item["GearKey"], {}), gear_types.get(item["GEARTYPE"], {}), local)
            record.update({k: gear[k] for k in ("part", "gearType", "stats", "uniqueMods")})
        else:
            material = materials.get(key, {})
            record["materialStats"] = material_stats(material, stat_groups, mods)
        record.update(filter_fields(item, materials.get(key, {}), local))
        result.append(record)
    if stamps != source_stamps(game_dir, files):
        raise ValueError("Game assets changed during extraction")
    return {"codexCatalogSchema": 2, "gameVersion": version_file.read_text(encoding="utf-8-sig").strip(),
        "sourceInstallDir": str(game_dir), "sourceFiles": stamps, "tableSha256": hashes,
        "items": result, "sources": index.sources,
        "boxes": {key: {"name": local(item["NameKey"]) or item["NameKey"], "dropKey": item["DropKey"],
            "retired": boolean(item["IsDeletedInServer"]) is True} for key, item in item_rows.items() if item["DropKey"]},
        "stages": {key: {"label": stage_label(stage, local), "type": stage["STAGETYPE"],
            "difficulty": stage["STAGEDIFFICULITY"], "level": int(stage["StageLevel"])} for key, stage in stages.items()},
        "events": {key: {"enabled": row["IsEnabled"].lower() == "true",
            "startUtc": row["StartDateUtc"].replace(" ", "T") + "Z",
            "endUtc": row["EndDateUtc"].replace(" ", "T") + "Z"} for key, row in events.items()},
        "unresolved": sorted(index.unresolved),
        "method": {
            "sources": "来源是本机配置中的可达路径：关卡掉箱→开箱→随机组→物品。不是怪物直接掉落物品，也不保证当前账号已经解锁或能进入。保留首通、英雄、活动和配方条件。",
            "probability": "权重只记录配置原值，未当作绝对概率；DLC、活动、分组和后端条件需要另行核实。",
            "recipes": "合成来源表示结果池，仍需满足配方阶级、等级、品质与投入条件。独立箱来源没有推断该箱的获得入口。",
            "filters": "part/gearType/materialType保留本机PARTS/GEARTYPE/MATERIALTYPE原枚举，中文优先使用游戏语言表。isUnique仅采用直接布尔字段，缺失为null；uniqueMods非空只证明带独特效果，不用于猜测独特装备分类。",
            "market": "英文名称取自本机英文语言表，不是 Steam market_hash_name。市场变体和实时可交易状态本机表不完整，未构造市场精确名称或价格。",
            "retired": "retired来自IsDeletedInServer，只表示该版本标记的旧定义；无来源条目表示本地配置未发现可达来源，不等于游戏永远无法取得。"}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game-dir", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / "data" / "game-codex.json")
    args = parser.parse_args()
    dest = args.out.resolve()
    if dest.is_relative_to(args.game_dir.resolve()):
        parser.error("Choose an output outside the game installation")
    data = read_game_codex(args.game_dir)
    dest.parent.mkdir(parents=True, exist_ok=True)
    name = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=dest.parent, suffix=".tmp", delete=False) as tmp:
            name = tmp.name
            json.dump(data, tmp, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            tmp.write("\n")
        os.replace(name, dest)
    finally:
        if name:
            Path(name).unlink(missing_ok=True)
    print(f"TBH {data['gameVersion']}: {len(data['items'])} codex items, {len(data['sources'])} source paths -> {dest}")


if __name__ == "__main__":
    main()
