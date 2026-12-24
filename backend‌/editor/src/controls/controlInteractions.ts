/** Exact Shanhaibi custom triggers and custom actions for all 28 control widget types. */

export interface ControlInteractionOption {
  value: string
  label: string
}

export interface ControlInteractionSpec {
  triggers: readonly ControlInteractionOption[]
  actions: readonly ControlInteractionOption[]
}

export const CONTROL_INTERACTION_SPECS: Record<string, ControlInteractionSpec> = {
  "widget.basic.dropdown-v2": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "optionSelectMapping",
        "label": "选中"
      },
      {
        "value": "optionUnselectMapping",
        "label": "未选中"
      },
      {
        "value": "optionSelectChangedMapping",
        "label": "选中变化时"
      },
      {
        "value": "switchLevelTrigger",
        "label": "切换层级"
      }
    ],
    "actions": [
      {
        "value": "selectItem",
        "label": "选中"
      },
      {
        "value": "unselect",
        "label": "取消选中"
      }
    ]
  },
  "widget.group.panel": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "zoomTrigger",
        "label": "缩放查看"
      },
      {
        "value": "scrollToTrigger",
        "label": "滚动到"
      }
    ],
    "actions": [
      {
        "value": "scrollToAction",
        "label": "滚动到"
      },
      {
        "value": "unselect",
        "label": "取消选中"
      },
      {
        "value": "wheelZoomCenter",
        "label": "设置滚轮缩放中心"
      },
      {
        "value": "wheelZoomScale",
        "label": "设置滚轮缩放比例"
      },
      {
        "value": "zoom",
        "label": "缩放查看"
      }
    ]
  },
  "widget.group.list-v2": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "SelectItemTrigger",
        "label": "选中某项时"
      },
      {
        "value": "UnselectItemTrigger",
        "label": "取消选中时"
      }
    ],
    "actions": [
      {
        "value": "switchLast",
        "label": "切换上一页"
      },
      {
        "value": "switchNext",
        "label": "切换下一页"
      },
      {
        "value": "unselect",
        "label": "取消选中"
      }
    ]
  },
  "widget.basic.button-v2": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "selectTrigger",
        "label": "选中"
      },
      {
        "value": "unSelectTrigger",
        "label": "取消选中"
      }
    ],
    "actions": [
      {
        "value": "selected",
        "label": "按钮选中"
      },
      {
        "value": "unSelected",
        "label": "取消按钮选中"
      }
    ]
  },
  "widget.group.popup": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      }
    ],
    "actions": [
      {
        "value": "hide-popup",
        "label": "关闭弹窗"
      },
      {
        "value": "show-popup",
        "label": "打开弹窗"
      }
    ]
  },
  "widget.group.buttons-v2": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "selectChanged",
        "label": "选中变化时"
      },
      {
        "value": "select",
        "label": "选中"
      },
      {
        "value": "unselect",
        "label": "取消选中"
      }
    ],
    "actions": [
      {
        "value": "select",
        "label": "选中"
      },
      {
        "value": "unselect",
        "label": "取消选中"
      },
      {
        "value": "next",
        "label": "向后滚动"
      },
      {
        "value": "pre",
        "label": "向前滚动"
      }
    ]
  },
  "widget.basic.search": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "searchTrigger",
        "label": "搜索"
      },
      {
        "value": "searcjTrigger",
        "label": "搜索（兼容旧版）"
      },
      {
        "value": "resetTrigger",
        "label": "取消搜索"
      }
    ],
    "actions": [
      {
        "value": "reset",
        "label": "取消搜索"
      },
      {
        "value": "search",
        "label": "搜索联动数据"
      }
    ]
  },
  "widget.basic.progress-bar": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "nodeTrigger",
        "label": "到达节点时"
      },
      {
        "value": "playCompleted",
        "label": "播放结束时"
      },
      {
        "value": "stepTrigger",
        "label": "进度改变时"
      }
    ],
    "actions": [
      {
        "value": "jumpAction",
        "label": "跳转节点"
      },
      {
        "value": "play",
        "label": "播放"
      },
      {
        "value": "reset",
        "label": "重置"
      },
      {
        "value": "stop",
        "label": "暂停"
      }
    ]
  },
  "widget.basic.iframe": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      }
    ],
    "actions": []
  },
  "widget.basic.weather-v2": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      }
    ],
    "actions": []
  },
  "widget.basic.timer-v2": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      }
    ],
    "actions": []
  },
  "widget.basic.calendar": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "changeDate",
        "label": "日期发生变化"
      }
    ],
    "actions": [
      {
        "value": "jumpDate",
        "label": "日期跳转"
      }
    ]
  },
  "widget.basic.timing": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      }
    ],
    "actions": [
      {
        "value": "resetTiming",
        "label": "重置顺计时"
      }
    ]
  },
  "widget.basic.time-scale": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "timeChanged",
        "label": "时间改变"
      }
    ],
    "actions": []
  },
  "widget.basic.graphical": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "svgSelectTrigger",
        "label": "选中图形"
      },
      {
        "value": "svgUnselectTrigger",
        "label": "取消图形选中"
      }
    ],
    "actions": []
  },
  "widget.basic.timeSelect": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "clearDate",
        "label": "清空时间"
      },
      {
        "value": "changeDate",
        "label": "时间改变时"
      }
    ],
    "actions": [
      {
        "value": "jumpSpecifyDate",
        "label": "跳转指定日期"
      },
      {
        "value": "jumpDate",
        "label": "跳转日期"
      },
      {
        "value": "reset",
        "label": "重置"
      }
    ]
  },
  "widget.basic.calendar-selector": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "clearDate",
        "label": "清空时间"
      },
      {
        "value": "changeDate",
        "label": "时间改变时"
      }
    ],
    "actions": [
      {
        "value": "jumpSpecifyDate",
        "label": "跳转指定日期"
      },
      {
        "value": "jumpDate",
        "label": "跳转日期"
      },
      {
        "value": "reset",
        "label": "重置"
      }
    ]
  },
  "widget.basic.ai-chat": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "aiEvent",
        "label": "AI事件"
      }
    ],
    "actions": []
  },
  "widget.map.gis2d": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      }
    ],
    "actions": []
  },
  "widget.basic.checkbox": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "checked",
        "label": "勾选"
      },
      {
        "value": "unchecked",
        "label": "取消勾选"
      }
    ],
    "actions": [
      {
        "value": "setChecked",
        "label": "设置勾选状态"
      }
    ]
  },
  "widget.basic.input": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "valueChanged",
        "label": "值变化时"
      }
    ],
    "actions": []
  },
  "widget.basic.switch": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "opened",
        "label": "打开"
      },
      {
        "value": "closed",
        "label": "关闭"
      }
    ],
    "actions": [
      {
        "value": "close",
        "label": "关闭"
      },
      {
        "value": "open",
        "label": "打开"
      }
    ]
  },
  "widget.basic.number-slider": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "valueChanged",
        "label": "数值变化时"
      }
    ],
    "actions": []
  },
  "widget.basic.time-slider": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "nodeTrigger",
        "label": "到达节点时"
      },
      {
        "value": "stepTrigger",
        "label": "步长触发"
      },
      {
        "value": "timeChanged",
        "label": "时间改变"
      }
    ],
    "actions": []
  },
  "widget.basic.color": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "colorChanged",
        "label": "颜色改变时"
      }
    ],
    "actions": []
  },
  "widget.basic.upload": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "fileChanged",
        "label": "文件改变时"
      }
    ],
    "actions": []
  },
  "widget.basic.tree": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "optionSelectMapping",
        "label": "选中"
      },
      {
        "value": "optionSelectChangedMapping",
        "label": "选中变化"
      },
      {
        "value": "optionUnselectMapping",
        "label": "取消选中"
      }
    ],
    "actions": [
      {
        "value": "selectItem",
        "label": "选中"
      }
    ]
  },
  "widget.group.panel-tab": {
    "triggers": [
      {
        "value": "appear",
        "label": "入场"
      },
      {
        "value": "disappear",
        "label": "离场"
      },
      {
        "value": "optionSelectChangedMapping",
        "label": "选中变化时"
      },
      {
        "value": "optionSelectMapping",
        "label": "选中"
      },
      {
        "value": "tabClick",
        "label": "选项卡被选中时"
      }
    ],
    "actions": [
      {
        "value": "switchTab",
        "label": "控制选项卡"
      }
    ]
  }
}

export function controlTriggersForWidgetType(widgetType?: string): readonly ControlInteractionOption[] {
  if (!widgetType) return []
  return CONTROL_INTERACTION_SPECS[widgetType]?.triggers ?? []
}

export function controlActionsForWidgetType(widgetType?: string): readonly ControlInteractionOption[] {
  if (!widgetType) return []
  return CONTROL_INTERACTION_SPECS[widgetType]?.actions ?? []
}
