"""Read Plaguelands category rewards and raw chest conditions from local game assets."""

import argparse
import json
import os
from pathlib import Path
import re
import struct
import tempfile

from game_assets import ROOT, localization_files, read_table, source_stamps, string_lookup
from extract_stages import DIFFICULTIES, parse_pool


GRADES = ("COMMON", "UNCOMMON", "RARE", "LEGENDARY", "IMMORTAL", "ARCANA", "BEYOND", "CELESTIAL", "DIVINE", "COSMIC")
GRADE_ZH = dict(zip(GRADES, ("普通", "罕见", "稀有", "传奇", "不朽", "至宝", "超凡", "天界", "神圣", "宇宙")))
PLAGUE_FAMILIES = {"soulstone": "污染灵魂石", "relic": "污染遗物", "reliquary": "污染遗物盒", "fruit": "瘟疫之果"}


def item_targets(item):
    """Keep crafting materials separate from event currency, tickets and plague items."""
    if item["ITEMTYPE"] == "GEAR":
        return ["gear:" + item["GRADE"]]
    if item["ITEMTYPE"] != "MATERIAL":
        return []
    key = item["ItemKey"]
    if item["CONTENTTYPE"] == "PLAGUE":
        family = next((name for prefix, name in (("1901", "soulstone"), ("162", "relic"),
            ("161", "reliquary"), ("1501", "fruit")) if key.startswith(prefix)), None)
        return ["plague:" + family] if family else []
    if item["ItemSynthesisType"] == "Material":
        return ["material:" + item["GRADE"]]
    return []


def parse_boosts(text):
    """Tooltip increases are relative reference text, never absolute drop probabilities."""
    result = {}
    family = None
    reverse_grades = {v: k for k, v in GRADE_ZH.items()}
    for line in re.sub(r"<[^>]+>", "", text or "").splitlines():
        if "装备获取概率" in line:
            family = "gear"
        elif "材料获取概率" in line:
            family = "material"
        elif "污染物品获取概率" in line:
            family = "plague"
        else:
            match = re.match(r"\s*[•·]\s*(.+?)\s*[:：]\s*(新增|提高\s*([\d.]+)%)", line)
            if not match or not family:
                continue
            label = match[1].strip()
            if family != "plague":
                grade = reverse_grades.get(label)
                key = family + ":" + grade if grade else None
            else:
                suffix = ("reliquary" if "遗物盒" in label else "relic" if "遗物" in label else
                    "soulstone" if "灵魂石" in label else "fruit" if "果实" in label else None)
                key = "plague:" + suffix if suffix else None
            if key:
                result[key] = {"kind": "new" if match[2] == "新增" else "increase",
                    "percent": None if match[2] == "新增" else float(match[3]), "label": label}
    return result


def statistic_bindings(blob, version):
    # AggregateStatViewData.Entry in the verified 1.3.2 metadata serializes
    # Category, Type, SubKey, Content, then the localization-key string.
    if version != "1.3.2":
        return {}
    result = {}
    for metric, stat_type, suffix in (("obtained", 3, "GetCount"), ("opened", 16, "OpenCount")):
        for family, sub_key, prefix in (("normal", 1, "Normal"), ("boss", 2, "Boss"), ("actBoss", 3, "ActBoss")):
            label = ("Satistics_Plague" + prefix + "Box" + suffix).encode("ascii")
            marker = struct.pack("<I", len(label)) + label
            pos = blob.find(marker)
            expected = (4, stat_type, sub_key, 2)
            if pos >= 16 and blob.find(marker, pos + 1) < 0 and struct.unpack_from("<4i", blob, pos - 16) == expected:
                result[metric + ":" + family] = {"category": 4, "type": stat_type,
                    "subKey": sub_key, "content": 2, "sourceLabel": label.decode("ascii")}
    return result


def chest_record(key, rate, items, drops, groups):
    item = items[key]
    rows = drops.get(item["DropKey"], [])
    grouped = {}
    unknown = []
    raw = []
    for row in rows:
        condition = (int(row["HeroKeyCondition"] or 0), row["EventKey"] or None)
        weight = int(row["Weight"])
        if weight < 0:
            raise ValueError("Negative drop weight")
        group = grouped.setdefault(condition, {"heroKeyCondition": condition[0], "eventKey": condition[1],
            "totalWeight": 0, "targetWeights": {}})
        group["totalWeight"] += weight
        if row["REWARDTYPE"] == "ITEM":
            reward_items = [row["RewardKey"]]
        elif row["REWARDTYPE"] == "ITEMGROUP":
            reward_items = [r["ItemKey"] for r in groups.get(row["RewardKey"], [])]
        else:
            reward_items = []
        # Actual groups are homogeneous by reward category/grade. Do not assume
        # a uniform item distribution if a future group mixes those categories.
        categories = {tuple(item_targets(items[k])) for k in reward_items if k in items}
        known = bool(reward_items) and all(k in items for k in reward_items) and len(categories) == 1
        keys = list(next(iter(categories))) if known else []
        if not known:
            unknown.append(row["REWARDTYPE"] + ":" + row["RewardKey"])
        for target in keys:
            group["targetWeights"][target] = group["targetWeights"].get(target, 0) + weight
        raw.append({"rewardType": row["REWARDTYPE"], "rewardKey": row["RewardKey"],
            "weight": weight, "heroKeyCondition": condition[0], "eventKey": condition[1],
            "targets": keys, "categoryKnown": known})
    types = sorted({r["DropType"] for r in rows})
    return {"itemKey": key, "dropKey": item["DropKey"], "baseRateM": int(rate or 0),
        "dropCooldownSeconds": int(item["DropCooldown"]) if item["DropCooldown"] else None,
        "dropType": types[0] if len(types) == 1 else None, "weightGroups": list(grouped.values()),
        "rawEntries": raw, "unknownRewardGroups": sorted(set(unknown)),
        "probabilityVerified": False}


def read_game_plague(game_dir):
    game_dir = game_dir.resolve()
    game_data = game_dir / "TaskBarHero_Data"
    version_file = game_dir / "Version.txt"
    source = game_data / "sharedassets0.assets"
    locale = localization_files(game_data)
    files = [version_file, source, *locale]
    stamps = source_stamps(game_dir, files)
    blob = source.read_bytes()
    hashes = {}
    local = string_lookup(*locale)
    table = lambda name, key, grouped=False: read_table(blob, name, key, hashes, grouped=grouped)
    stages = table("StageInfoData", "StageKey")
    items = table("ItemInfoData", "ItemKey")
    drops = table("DropInfoData", "DropKey", True)
    groups = table("ItemGroupInfoData", "ItemGroupKey", True)
    intensity = table("PlagueIntensityInfoData", "PlagueIntensity", True)
    periods = table("EventPeriodInfoData", "EventKey")
    rows = []
    target_keys = set()
    for key, stage in stages.items():
        if stage["STAGETYPE"] != "PLAGUE":
            continue
        reward_text = local(stage["rewardString"]) or ""
        boosts = parse_boosts(reward_text)
        target_keys.update(boosts)
        rows.append({"key": key, "difficulty": stage["STAGEDIFFICULITY"],
            "difficultyLabel": DIFFICULTIES.get(stage["STAGEDIFFICULITY"], stage["STAGEDIFFICULITY"]),
            "intensity": int(stage["StageNo"]), "level": int(stage["StageLevel"]),
            "baseWaves": int(stage["WaveAmount"]), "monstersPerWave": int(stage["WaveMonsterAmount"]),
            "mobWeights": parse_pool(stage["Monsters"]), "bossKey": stage["BossMonsterKey"],
            "intensityStats": [{"stat": r["STATTYPE"], "mod": r["MODTYPE"], "value": int(r["Value"])}
                for r in intensity.get(stage["StageNo"], [])],
            "rewardText": reward_text, "boosts": boosts,
            "normalBox": chest_record(stage["MonsterDropItemKey"], stage["MonsterDropItemRateM"], items, drops, groups),
            "bossBox": chest_record(stage["BossDropItemKey"], stage["BossDropItemRateM"], items, drops, groups)})
    targets = []
    # Numerical planning remains available in installations without a supported
    # Chinese bundle; the tooltip comparisons alone are then left absent.
    if not target_keys:
        available = {key for row in rows for box in (row["normalBox"], row["bossBox"])
                     for group in box["weightGroups"] for key in group["targetWeights"]}
        target_keys = {key for key in available if key.startswith("plague:") or key.split(":")[-1] in GRADES[4:]}
    for family, label in (("gear", "装备"), ("material", "材料")):
        for grade in GRADES:
            key = family + ":" + grade
            if key in target_keys:
                targets.append({"key": key, "label": GRADE_ZH[grade] + label, "family": family, "grade": grade})
    for family, label in PLAGUE_FAMILIES.items():
        key = "plague:" + family
        if key in target_keys:
            targets.append({"key": key, "label": label, "family": "plague", "grade": None,
                "scope": "最低品质随难度变化；跨难度比较须同时查看奖励说明"})
    if stamps != source_stamps(game_dir, files):
        raise ValueError("Game assets changed during extraction")
    version = version_file.read_text(encoding="utf-8-sig").strip()
    return {"plagueCatalogSchema": 1, "gameVersion": version,
        "sourceInstallDir": str(game_dir), "sourceFiles": stamps, "tableSha256": hashes,
        "targets": targets, "stages": rows,
        "statisticsBindings": statistic_bindings(blob, version),
        "events": {key: {"enabled": r["IsEnabled"].lower() == "true",
            "startUtc": r["StartDateUtc"].replace(" ", "T") + "Z",
            "endUtc": r["EndDateUtc"].replace(" ", "T") + "Z"} for key, r in periods.items()},
        "method": {
            "source": "本机 StageInfoData / ItemInfoData / DropInfoData / ItemGroupInfoData / PlagueIntensityInfoData 与游戏中文说明。",
            "boosts": "游戏说明的提高百分比是相对增幅，新增无绝对概率。不同难度的基准和污染物最低品质不同，不能直接跨难度比较增幅。",
            "weights": "保留 EachDropOneWeight_DLCVariant 的英雄条件和活动条件。targetWeights 只是对应类别的原始权重，不是每轮概率；分母须包含其他掉落。运行时分支、服务器处理与完整掉箱流程尚未核实。",
            "materials": "材料目标只含可用于材料合成的非污染材料；不包含活动币、糖果、门票和污染物。",
            "cooldown": "dropCooldownSeconds 来自 ItemInfoData.DropCooldown，不是自动开箱时间。冷却作用域、起点和触发概率的运行时处理待核实。",
            "timing": "瘟疫额外强度修饰和特殊怪使常规关计时模型不可直接套用；优先采集当前配置每轮实际结算间隔。",
            "pollution": "本地说明确认瘟疫中持续消耗污染度，其他地区与腐蚀恢复。额度、恢复速度、入口冷却及锁定状态来自后端初始化响应，常规存档不足以还原。",
            "aggregates": "1.3.2 metadata 枚举：Content.Plague=2；BoxObtain=3，BoxOpen=16，ItemObtain=4。ItemObtain 未按当前目标类别和来源细分，不能将库存净增当总掉落。"}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--game-dir", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / "data" / "game-plague.json")
    args = parser.parse_args()
    dest = args.out.resolve()
    if dest.is_relative_to(args.game_dir.resolve()):
        parser.error("Choose an output outside the game installation")
    data = read_game_plague(args.game_dir)
    dest.parent.mkdir(parents=True, exist_ok=True)
    name = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=dest.parent, suffix=".tmp", delete=False) as tmp:
            name = tmp.name
            json.dump(data, tmp, ensure_ascii=False, indent=2, allow_nan=False)
            tmp.write("\n")
        os.replace(name, dest)
    finally:
        if name:
            Path(name).unlink(missing_ok=True)
    print(f"TBH {data['gameVersion']}: {len(data['stages'])} plague routes, {len(data['targets'])} reward targets -> {dest}")


if __name__ == "__main__":
    main()
