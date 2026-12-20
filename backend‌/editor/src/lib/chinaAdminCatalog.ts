/**
 * 34 Chinese provinces & 498 prefecture cities/districts with pinyin initials and center coordinates.
 * Drives the virtualized `中国各省市轮廓` layer tree and the top-right A–Z `选择区域` drawer.
 *
 * ZERO React, DOM, or external CDN dependencies (100% publish-bundle safe).
 */

export interface ChinaAdminDistrict {
  readonly code: number
  readonly name: string
  readonly pos?: readonly [number, number]
}

export interface ChinaAdminProvince {
  readonly code: number
  readonly name: string
  readonly initial: string
  readonly pos: readonly [number, number]
  readonly children: readonly ChinaAdminDistrict[]
}

export const CHINA_PINYIN_INITIALS = [
  "A",
  "B",
  "C",
  "F",
  "G",
  "H",
  "J",
  "L",
  "N",
  "Q",
  "S",
  "T",
  "X",
  "Y",
  "Z",
] as const

export const CHINA_ADMIN_PROVINCES: readonly ChinaAdminProvince[] = [
  { code: 110000, name: "北京市", initial: "B", pos: [116.4706, 40.2558], children: [{ code: 110101, name: "东城区" }, { code: 110102, name: "西城区" }, { code: 110105, name: "朝阳区" }, { code: 110106, name: "丰台区" }, { code: 110107, name: "石景山区" }, { code: 110108, name: "海淀区" }, { code: 110109, name: "门头沟区" }, { code: 110111, name: "房山区" }, { code: 110112, name: "通州区" }, { code: 110113, name: "顺义区" }, { code: 110114, name: "昌平区" }, { code: 110115, name: "大兴区" }, { code: 110116, name: "怀柔区" }, { code: 110117, name: "平谷区" }, { code: 110118, name: "密云区" }, { code: 110119, name: "延庆区" }] },
  { code: 120000, name: "天津市", initial: "T", pos: [117.3865, 39.4095], children: [{ code: 120101, name: "和平区" }, { code: 120102, name: "河东区" }, { code: 120103, name: "河西区" }, { code: 120104, name: "南开区" }, { code: 120105, name: "河北区" }, { code: 120106, name: "红桥区" }, { code: 120110, name: "东丽区" }, { code: 120111, name: "西青区" }, { code: 120112, name: "津南区" }, { code: 120113, name: "北辰区" }, { code: 120114, name: "武清区" }, { code: 120115, name: "宝坻区" }, { code: 120116, name: "滨海新区" }, { code: 120117, name: "宁河区" }, { code: 120118, name: "静海区" }, { code: 120119, name: "蓟州区" }] },
  { code: 130000, name: "河北省", initial: "H", pos: [116.6689, 39.4107], children: [{ code: 130100, name: "石家庄市" }, { code: 130200, name: "唐山市" }, { code: 130300, name: "秦皇岛市" }, { code: 130400, name: "邯郸市" }, { code: 130500, name: "邢台市" }, { code: 130600, name: "保定市" }, { code: 130700, name: "张家口市" }, { code: 130800, name: "承德市" }, { code: 130900, name: "沧州市" }, { code: 131000, name: "廊坊市" }, { code: 131100, name: "衡水市" }] },
  { code: 140000, name: "山西省", initial: "S", pos: [112.3992, 37.7242], children: [{ code: 140100, name: "太原市" }, { code: 140200, name: "大同市" }, { code: 140300, name: "阳泉市" }, { code: 140400, name: "长治市" }, { code: 140500, name: "晋城市" }, { code: 140600, name: "朔州市" }, { code: 140700, name: "晋中市" }, { code: 140800, name: "运城市" }, { code: 140900, name: "忻州市" }, { code: 141000, name: "临汾市" }, { code: 141100, name: "吕梁市" }] },
  { code: 150000, name: "内蒙古自治区", initial: "N", pos: [111.6207, 45.9403], children: [{ code: 150100, name: "呼和浩特市" }, { code: 150200, name: "包头市" }, { code: 150300, name: "乌海市" }, { code: 150400, name: "赤峰市" }, { code: 150500, name: "通辽市" }, { code: 150600, name: "鄂尔多斯市" }, { code: 150700, name: "呼伦贝尔市" }, { code: 150800, name: "巴彦淖尔市" }, { code: 150900, name: "乌兰察布市" }, { code: 152200, name: "兴安盟" }, { code: 152500, name: "锡林郭勒盟" }, { code: 152900, name: "阿拉善盟" }] },
  { code: 210000, name: "辽宁省", initial: "L", pos: [122.3186, 41.1491], children: [{ code: 210100, name: "沈阳市" }, { code: 210200, name: "大连市" }, { code: 210300, name: "鞍山市" }, { code: 210400, name: "抚顺市" }, { code: 210500, name: "本溪市" }, { code: 210600, name: "丹东市" }, { code: 210700, name: "锦州市" }, { code: 210800, name: "营口市" }, { code: 210900, name: "阜新市" }, { code: 211000, name: "辽阳市" }, { code: 211100, name: "盘锦市" }, { code: 211200, name: "铁岭市" }, { code: 211300, name: "朝阳市" }, { code: 211400, name: "葫芦岛市" }] },
  { code: 220000, name: "吉林省", initial: "J", pos: [126.4815, 43.6467], children: [{ code: 220100, name: "长春市" }, { code: 220200, name: "吉林市" }, { code: 220300, name: "四平市" }, { code: 220400, name: "辽源市" }, { code: 220500, name: "通化市" }, { code: 220600, name: "白山市" }, { code: 220700, name: "松原市" }, { code: 220800, name: "白城市" }, { code: 222400, name: "延边朝鲜族自治州" }] },
  { code: 230000, name: "黑龙江省", initial: "H", pos: [128.1389, 48.7493], children: [{ code: 230100, name: "哈尔滨市" }, { code: 230200, name: "齐齐哈尔市" }, { code: 230300, name: "鸡西市" }, { code: 230400, name: "鹤岗市" }, { code: 230500, name: "双鸭山市" }, { code: 230600, name: "大庆市" }, { code: 230700, name: "伊春市" }, { code: 230800, name: "佳木斯市" }, { code: 230900, name: "七台河市" }, { code: 231000, name: "牡丹江市" }, { code: 231100, name: "黑河市" }, { code: 231200, name: "绥化市" }, { code: 232700, name: "大兴安岭地区" }] },
  { code: 310000, name: "上海市", initial: "S", pos: [121.4911, 31.2747], children: [{ code: 310101, name: "黄浦区", pos: [121.4833, 31.216] }, { code: 310104, name: "徐汇区", pos: [121.4337, 31.1605] }, { code: 310105, name: "长宁区", pos: [121.3856, 31.2117] }, { code: 310106, name: "静安区", pos: [121.4508, 31.268] }, { code: 310107, name: "普陀区", pos: [121.3889, 31.2607] }, { code: 310109, name: "虹口区", pos: [121.4889, 31.279] }, { code: 310110, name: "杨浦区", pos: [121.5275, 31.2969] }, { code: 310112, name: "闵行区", pos: [121.4076, 31.1179] }, { code: 310113, name: "宝山区", pos: [121.4127, 31.3887] }, { code: 310114, name: "嘉定区", pos: [121.2438, 31.3621] }, { code: 310115, name: "浦东新区", pos: [121.735, 31.0864] }, { code: 310116, name: "金山区", pos: [121.2339, 30.8134] }, { code: 310117, name: "松江区", pos: [121.1985, 31.0288] }, { code: 310118, name: "青浦区", pos: [121.0903, 31.1157] }, { code: 310120, name: "奉贤区", pos: [121.5725, 30.8857] }, { code: 310151, name: "崇明区", pos: [121.6828, 31.5647] }] },
  { code: 320000, name: "江苏省", initial: "J", pos: [119.1693, 32.9682], children: [{ code: 320100, name: "南京市" }, { code: 320200, name: "无锡市" }, { code: 320300, name: "徐州市" }, { code: 320400, name: "常州市" }, { code: 320500, name: "苏州市" }, { code: 320600, name: "南通市" }, { code: 320700, name: "连云港市" }, { code: 320800, name: "淮安市" }, { code: 320900, name: "盐城市" }, { code: 321000, name: "扬州市" }, { code: 321100, name: "镇江市" }, { code: 321200, name: "泰州市" }, { code: 321300, name: "宿迁市" }] },
  { code: 330000, name: "浙江省", initial: "Z", pos: [120.432, 29.1773], children: [{ code: 330100, name: "杭州市", pos: [119.5335, 29.88] }, { code: 330200, name: "宁波市", pos: [121.5672, 29.6749] }, { code: 330300, name: "温州市", pos: [120.4421, 27.8764] }, { code: 330400, name: "嘉兴市", pos: [120.7853, 30.6471] }, { code: 330500, name: "湖州市", pos: [119.863, 30.7769] }, { code: 330600, name: "绍兴市", pos: [120.5603, 29.7571] }, { code: 330700, name: "金华市", pos: [120.0082, 29.1026] }, { code: 330800, name: "衢州市", pos: [118.687, 28.8696] }, { code: 330900, name: "舟山市", pos: [122.2288, 30.236] }, { code: 331000, name: "台州市", pos: [121.1181, 28.6788] }, { code: 331100, name: "丽水市", pos: [119.5693, 28.1863] }] },
  { code: 340000, name: "安徽省", initial: "A", pos: [117.2663, 32.0608], children: [{ code: 340100, name: "合肥市" }, { code: 340200, name: "芜湖市" }, { code: 340300, name: "蚌埠市" }, { code: 340400, name: "淮南市" }, { code: 340500, name: "马鞍山市" }, { code: 340600, name: "淮北市" }, { code: 340700, name: "铜陵市" }, { code: 340800, name: "安庆市" }, { code: 341000, name: "黄山市" }, { code: 341100, name: "滁州市" }, { code: 341200, name: "阜阳市" }, { code: 341300, name: "宿州市" }, { code: 341500, name: "六安市" }, { code: 341600, name: "亳州市" }, { code: 341700, name: "池州市" }, { code: 341800, name: "宣城市" }] },
  { code: 350000, name: "福建省", initial: "F", pos: [118.1586, 25.9553], children: [{ code: 350100, name: "福州市", pos: [119.448, 25.9639] }, { code: 350200, name: "厦门市", pos: [118.1405, 24.6603] }, { code: 350300, name: "莆田市", pos: [119.0311, 25.3718] }, { code: 350400, name: "三明市", pos: [117.5271, 26.3065] }, { code: 350500, name: "泉州市", pos: [118.2961, 25.1628] }, { code: 350600, name: "漳州市", pos: [117.5268, 24.3831] }, { code: 350700, name: "南平市", pos: [118.1394, 27.2826] }, { code: 350800, name: "龙岩市", pos: [116.8008, 25.2043] }, { code: 350900, name: "宁德市", pos: [119.6376, 26.9775] }] },
  { code: 360000, name: "江西省", initial: "J", pos: [116.0296, 27.3167], children: [{ code: 360100, name: "南昌市" }, { code: 360200, name: "景德镇市" }, { code: 360300, name: "萍乡市" }, { code: 360400, name: "九江市" }, { code: 360500, name: "新余市" }, { code: 360600, name: "鹰潭市" }, { code: 360700, name: "赣州市" }, { code: 360800, name: "吉安市" }, { code: 360900, name: "宜春市" }, { code: 361000, name: "抚州市" }, { code: 361100, name: "上饶市" }] },
  { code: 370000, name: "山东省", initial: "S", pos: [118.7665, 36.4019], children: [{ code: 370100, name: "济南市" }, { code: 370200, name: "青岛市" }, { code: 370300, name: "淄博市" }, { code: 370400, name: "枣庄市" }, { code: 370500, name: "东营市" }, { code: 370600, name: "烟台市" }, { code: 370700, name: "潍坊市" }, { code: 370800, name: "济宁市" }, { code: 370900, name: "泰安市" }, { code: 371000, name: "威海市" }, { code: 371100, name: "日照市" }, { code: 371300, name: "临沂市" }, { code: 371400, name: "德州市" }, { code: 371500, name: "聊城市" }, { code: 371600, name: "滨州市" }, { code: 371700, name: "菏泽市" }] },
  { code: 410000, name: "河南省", initial: "H", pos: [113.5021, 33.9113], children: [{ code: 410100, name: "郑州市" }, { code: 410200, name: "开封市" }, { code: 410300, name: "洛阳市" }, { code: 410400, name: "平顶山市" }, { code: 410500, name: "安阳市" }, { code: 410600, name: "鹤壁市" }, { code: 410700, name: "新乡市" }, { code: 410800, name: "焦作市" }, { code: 410900, name: "濮阳市" }, { code: 411000, name: "许昌市" }, { code: 411100, name: "漯河市" }, { code: 411200, name: "三门峡市" }, { code: 411300, name: "南阳市" }, { code: 411400, name: "商丘市" }, { code: 411500, name: "信阳市" }, { code: 411600, name: "周口市" }, { code: 411700, name: "驻马店市" }, { code: 419001, name: "济源市" }] },
  { code: 420000, name: "湖北省", initial: "H", pos: [112.2533, 31.1762], children: [{ code: 420100, name: "武汉市", pos: [114.392, 30.6678] }, { code: 420200, name: "黄石市", pos: [115.022, 29.9183] }, { code: 420300, name: "十堰市", pos: [110.512, 32.3955] }, { code: 420500, name: "宜昌市", pos: [111.171, 30.7597] }, { code: 420600, name: "襄阳市", pos: [111.9421, 31.9346] }, { code: 420700, name: "鄂州市", pos: [114.7971, 30.3166] }, { code: 420800, name: "荆门市", pos: [112.6782, 31.006] }, { code: 420900, name: "孝感市", pos: [113.954, 31.1209] }, { code: 421000, name: "荆州市", pos: [112.6678, 30.0469] }, { code: 421100, name: "黄冈市", pos: [115.2687, 30.6674] }, { code: 421200, name: "咸宁市", pos: [114.2535, 29.665] }, { code: 421300, name: "随州市", pos: [113.4286, 31.8814] }, { code: 422800, name: "恩施土家族苗族自治州", pos: [109.5047, 30.2616] }, { code: 429004, name: "仙桃市", pos: [113.3837, 30.2994] }, { code: 429005, name: "潜江市", pos: [112.768, 30.3619] }, { code: 429006, name: "天门市", pos: [113.0296, 30.6412] }, { code: 429021, name: "神农架林区", pos: [110.4615, 31.5784] }] },
  { code: 430000, name: "湖南省", initial: "H", pos: [111.5218, 27.4161], children: [{ code: 430100, name: "长沙市" }, { code: 430200, name: "株洲市" }, { code: 430300, name: "湘潭市" }, { code: 430400, name: "衡阳市" }, { code: 430500, name: "邵阳市" }, { code: 430600, name: "岳阳市" }, { code: 430700, name: "常德市" }, { code: 430800, name: "张家界市" }, { code: 430900, name: "益阳市" }, { code: 431000, name: "郴州市" }, { code: 431100, name: "永州市" }, { code: 431200, name: "怀化市" }, { code: 431300, name: "娄底市" }, { code: 433100, name: "湘西土家族苗族自治州" }] },
  { code: 440000, name: "广东省", initial: "G", pos: [113.4242, 22.8887], children: [{ code: 440100, name: "广州市" }, { code: 440200, name: "韶关市" }, { code: 440300, name: "深圳市" }, { code: 440400, name: "珠海市" }, { code: 440500, name: "汕头市" }, { code: 440600, name: "佛山市" }, { code: 440700, name: "江门市" }, { code: 440800, name: "湛江市" }, { code: 440900, name: "茂名市" }, { code: 441200, name: "肇庆市" }, { code: 441300, name: "惠州市" }, { code: 441400, name: "梅州市" }, { code: 441500, name: "汕尾市" }, { code: 441600, name: "河源市" }, { code: 441700, name: "阳江市" }, { code: 441800, name: "清远市" }, { code: 441900, name: "东莞市" }, { code: 442000, name: "中山市" }, { code: 445100, name: "潮州市" }, { code: 445200, name: "揭阳市" }, { code: 445300, name: "云浮市" }] },
  { code: 450000, name: "广西壮族自治区", initial: "G", pos: [108.2746, 23.728], children: [{ code: 450100, name: "南宁市" }, { code: 450200, name: "柳州市" }, { code: 450300, name: "桂林市" }, { code: 450400, name: "梧州市" }, { code: 450500, name: "北海市" }, { code: 450600, name: "防城港市" }, { code: 450700, name: "钦州市" }, { code: 450800, name: "贵港市" }, { code: 450900, name: "玉林市" }, { code: 451000, name: "百色市" }, { code: 451100, name: "贺州市" }, { code: 451200, name: "河池市" }, { code: 451300, name: "来宾市" }, { code: 451400, name: "崇左市" }] },
  { code: 460000, name: "海南省", initial: "H", pos: [113.215, 12.1186], children: [{ code: 460100, name: "海口市" }, { code: 460200, name: "三亚市" }, { code: 460300, name: "三沙市" }, { code: 460400, name: "儋州市" }, { code: 469001, name: "五指山市" }, { code: 469002, name: "琼海市" }, { code: 469005, name: "文昌市" }, { code: 469006, name: "万宁市" }, { code: 469007, name: "东方市" }, { code: 469021, name: "定安县" }, { code: 469022, name: "屯昌县" }, { code: 469023, name: "澄迈县" }, { code: 469024, name: "临高县" }, { code: 469025, name: "白沙黎族自治县" }, { code: 469026, name: "昌江黎族自治县" }, { code: 469027, name: "乐东黎族自治县" }, { code: 469028, name: "陵水黎族自治县" }, { code: 469029, name: "保亭黎族苗族自治县" }, { code: 469030, name: "琼中黎族苗族自治县" }] },
  { code: 500000, name: "重庆市", initial: "C", pos: [107.7483, 30.2028], children: [{ code: 500101, name: "万州区" }, { code: 500102, name: "涪陵区" }, { code: 500103, name: "渝中区" }, { code: 500104, name: "大渡口区" }, { code: 500105, name: "江北区" }, { code: 500106, name: "沙坪坝区" }, { code: 500107, name: "九龙坡区" }, { code: 500108, name: "南岸区" }, { code: 500109, name: "北碚区" }, { code: 500110, name: "綦江区" }, { code: 500111, name: "大足区" }, { code: 500112, name: "渝北区" }, { code: 500113, name: "巴南区" }, { code: 500114, name: "黔江区" }, { code: 500115, name: "长寿区" }, { code: 500116, name: "江津区" }, { code: 500117, name: "合川区" }, { code: 500118, name: "永川区" }, { code: 500119, name: "南川区" }, { code: 500120, name: "璧山区" }, { code: 500151, name: "铜梁区" }, { code: 500152, name: "潼南区" }, { code: 500153, name: "荣昌区" }, { code: 500154, name: "开州区" }, { code: 500155, name: "梁平区" }, { code: 500156, name: "武隆区" }, { code: 500229, name: "城口县" }, { code: 500230, name: "丰都县" }, { code: 500231, name: "垫江县" }, { code: 500233, name: "忠县" }, { code: 500235, name: "云阳县" }, { code: 500236, name: "奉节县" }, { code: 500237, name: "巫山县" }, { code: 500238, name: "巫溪县" }, { code: 500240, name: "石柱土家族自治县" }, { code: 500241, name: "秀山土家族苗族自治县" }, { code: 500242, name: "酉阳土家族苗族自治县" }, { code: 500243, name: "彭水苗族土家族自治县" }] },
  { code: 510000, name: "四川省", initial: "S", pos: [102.9483, 30.2661], children: [{ code: 510100, name: "成都市" }, { code: 510300, name: "自贡市" }, { code: 510400, name: "攀枝花市" }, { code: 510500, name: "泸州市" }, { code: 510600, name: "德阳市" }, { code: 510700, name: "绵阳市" }, { code: 510800, name: "广元市" }, { code: 510900, name: "遂宁市" }, { code: 511000, name: "内江市" }, { code: 511100, name: "乐山市" }, { code: 511300, name: "南充市" }, { code: 511400, name: "眉山市" }, { code: 511500, name: "宜宾市" }, { code: 511600, name: "广安市" }, { code: 511700, name: "达州市" }, { code: 511800, name: "雅安市" }, { code: 511900, name: "巴中市" }, { code: 512000, name: "资阳市" }, { code: 513200, name: "阿坝藏族羌族自治州" }, { code: 513300, name: "甘孜藏族自治州" }, { code: 513400, name: "凉山彝族自治州" }] },
  { code: 520000, name: "贵州省", initial: "G", pos: [106.5992, 26.9415], children: [{ code: 520100, name: "贵阳市" }, { code: 520200, name: "六盘水市" }, { code: 520300, name: "遵义市" }, { code: 520400, name: "安顺市" }, { code: 520500, name: "毕节市" }, { code: 520600, name: "铜仁市" }, { code: 522300, name: "黔西南布依族苗族自治州" }, { code: 522600, name: "黔东南苗族侗族自治州" }, { code: 522700, name: "黔南布依族苗族自治州" }] },
  { code: 530000, name: "云南省", initial: "Y", pos: [101.8605, 25.2507], children: [{ code: 530100, name: "昆明市" }, { code: 530300, name: "曲靖市" }, { code: 530400, name: "玉溪市" }, { code: 530500, name: "保山市" }, { code: 530600, name: "昭通市" }, { code: 530700, name: "丽江市" }, { code: 530800, name: "普洱市" }, { code: 530900, name: "临沧市" }, { code: 532300, name: "楚雄彝族自治州" }, { code: 532500, name: "红河哈尼族彝族自治州" }, { code: 532600, name: "文山壮族苗族自治州" }, { code: 532800, name: "西双版纳傣族自治州" }, { code: 532900, name: "大理白族自治州" }, { code: 533100, name: "德宏傣族景颇族自治州" }, { code: 533300, name: "怒江傈僳族自治州" }, { code: 533400, name: "迪庆藏族自治州" }] },
  { code: 540000, name: "西藏自治区", initial: "X", pos: [88.7549, 31.7937], children: [{ code: 540100, name: "拉萨市" }, { code: 540200, name: "日喀则市" }, { code: 540300, name: "昌都市" }, { code: 540400, name: "林芝市" }, { code: 540500, name: "山南市" }, { code: 540600, name: "那曲市" }, { code: 542500, name: "阿里地区" }] },
  { code: 610000, name: "陕西省", initial: "S", pos: [108.3716, 35.7436], children: [{ code: 610100, name: "西安市", pos: [108.744, 34.2202] }, { code: 610200, name: "铜川市", pos: [109.0396, 35.1938] }, { code: 610300, name: "宝鸡市", pos: [107.1836, 34.346] }, { code: 610400, name: "咸阳市", pos: [108.4126, 34.8711] }, { code: 610500, name: "渭南市", pos: [109.7883, 35.036] }, { code: 610600, name: "延安市", pos: [109.1056, 36.429] }, { code: 610700, name: "汉中市", pos: [106.8863, 33.0144] }, { code: 610800, name: "榆林市", pos: [109.2527, 38.2159] }, { code: 610900, name: "安康市", pos: [109.1141, 32.7798] }, { code: 611000, name: "商洛市", pos: [109.7983, 33.7672] }] },
  { code: 620000, name: "甘肃省", initial: "G", pos: [100.5258, 37.8708], children: [{ code: 620100, name: "兰州市" }, { code: 620200, name: "嘉峪关市" }, { code: 620300, name: "金昌市" }, { code: 620400, name: "白银市" }, { code: 620500, name: "天水市" }, { code: 620600, name: "武威市" }, { code: 620700, name: "张掖市" }, { code: 620800, name: "平凉市" }, { code: 620900, name: "酒泉市" }, { code: 621000, name: "庆阳市" }, { code: 621100, name: "定西市" }, { code: 621200, name: "陇南市" }, { code: 622900, name: "临夏回族自治州" }, { code: 623000, name: "甘南藏族自治州" }] },
  { code: 630000, name: "青海省", initial: "Q", pos: [96.2358, 35.4935], children: [{ code: 630100, name: "西宁市", pos: [101.3919, 36.8532] }, { code: 630200, name: "海东市", pos: [102.3689, 36.3029] }, { code: 632200, name: "海北藏族自治州", pos: [100.3677, 37.9252] }, { code: 632300, name: "黄南藏族自治州", pos: [101.5691, 35.1316] }, { code: 632500, name: "海南藏族自治州", pos: [100.3469, 35.9183] }, { code: 632600, name: "果洛藏族自治州", pos: [99.3563, 34.0873] }, { code: 632700, name: "玉树藏族自治州", pos: [93.5791, 33.9709] }, { code: 632800, name: "海西蒙古族藏族自治州", pos: [94.6662, 36.0313] }] },
  { code: 640000, name: "宁夏回族自治区", initial: "N", pos: [105.9731, 37.3386], children: [{ code: 640100, name: "银川市" }, { code: 640200, name: "石嘴山市" }, { code: 640300, name: "吴忠市" }, { code: 640400, name: "固原市" }, { code: 640500, name: "中卫市" }] },
  { code: 650000, name: "新疆维吾尔自治区", initial: "X", pos: [84.9444, 42.1925], children: [{ code: 650100, name: "乌鲁木齐市", pos: [87.617733, 43.792818] }, { code: 650200, name: "克拉玛依市", pos: [85.153061, 45.574001] }, { code: 650400, name: "吐鲁番市", pos: [89.184078, 42.947613] }, { code: 650500, name: "哈密市", pos: [92.793023, 43.784852] }, { code: 652300, name: "昌吉回族自治州", pos: [89.662627, 44.228827] }, { code: 652700, name: "博尔塔拉蒙古自治州", pos: [83.070326, 44.545729] }, { code: 652800, name: "巴音郭楞蒙古自治州", pos: [88.940667, 40.838337] }, { code: 652900, name: "阿克苏地区", pos: [80.265068, 41.170712] }, { code: 653000, name: "克孜勒苏柯尔克孜自治州", pos: [76.089538, 39.999866] }, { code: 653100, name: "喀什地区", pos: [77.504385, 38.870254] }, { code: 653200, name: "和田地区", pos: [79.92533, 37.110687] }, { code: 654000, name: "伊犁哈萨克自治州", pos: [81.317946, 43.92186] }, { code: 654200, name: "塔城地区", pos: [84.902221, 46.297571] }, { code: 654300, name: "阿勒泰地区", pos: [88.13963, 47.848393] }, { code: 659001, name: "石河子市", pos: [86.041865, 44.32424] }, { code: 659002, name: "阿拉尔市", pos: [81.567838, 40.635761] }, { code: 659003, name: "图木舒克市", pos: [79.127125, 39.866487] }, { code: 659004, name: "五家渠市", pos: [87.565059, 44.374621] }, { code: 659005, name: "北屯市", pos: [88.005776, 47.228917] }, { code: 659006, name: "铁门关市", pos: [88.90758, 39.124762] }, { code: 659007, name: "双河市", pos: [82.5072, 44.814922] }, { code: 659008, name: "可克达拉市", pos: [80.588739, 43.930255] }, { code: 659009, name: "昆玉市", pos: [78.473334, 37.700721] }, { code: 659010, name: "胡杨河市", pos: [84.752527, 44.876014] }, { code: 659011, name: "新星市", pos: [93.57321, 42.713838] }, { code: 659012, name: "白杨市", pos: [82.449645, 45.862991] }, { code: 659013, name: "草湖市", pos: [75.9678769, 39.2693759] }] },
  { code: 710000, name: "台湾省", initial: "T", pos: [122.003, 23.9284], children: [{ code: 710001, name: "高雄市" }, { code: 710003, name: "花莲县" }, { code: 710004, name: "基隆市" }, { code: 710005, name: "嘉义市" }, { code: 710006, name: "嘉义县" }, { code: 710007, name: "苗栗县" }, { code: 710008, name: "南投县" }, { code: 710009, name: "台北市" }, { code: 710010, name: "澎湖县" }, { code: 710011, name: "屏东县" }, { code: 710012, name: "新北市" }, { code: 710013, name: "台东县" }, { code: 710014, name: "台南市" }, { code: 710016, name: "台中市" }, { code: 710018, name: "桃园市" }, { code: 710019, name: "新竹市" }, { code: 710020, name: "新竹县" }, { code: 710021, name: "宜兰县" }, { code: 710022, name: "云林县" }, { code: 710023, name: "彰化县" }] },
  { code: 810000, name: "香港特别行政区", initial: "X", pos: [114.1248, 22.3687], children: [{ code: 810001, name: "中西区" }, { code: 810002, name: "湾仔区" }, { code: 810003, name: "东区" }, { code: 810004, name: "南区" }, { code: 810005, name: "油尖旺区" }, { code: 810006, name: "深水埗区" }, { code: 810007, name: "九龙城区" }, { code: 810008, name: "黄大仙区" }, { code: 810009, name: "观塘区" }, { code: 810010, name: "荃湾区" }, { code: 810011, name: "屯门区" }, { code: 810012, name: "元朗区" }, { code: 810013, name: "北区" }, { code: 810014, name: "大埔区" }, { code: 810015, name: "西贡区" }, { code: 810016, name: "沙田区" }, { code: 810017, name: "葵青区" }, { code: 810018, name: "离岛区" }] },
  { code: 820000, name: "澳门特别行政区", initial: "A", pos: [113.5692, 22.1599], children: [{ code: 820001, name: "花地玛堂区" }, { code: 820002, name: "花王堂区" }, { code: 820003, name: "望德堂区" }, { code: 820004, name: "大堂区" }, { code: 820005, name: "风顺堂区" }, { code: 820006, name: "嘉模堂区" }, { code: 820007, name: "路凼填海区" }, { code: 820008, name: "圣方济各堂区" }] },
]

export function countChinaAdminNodes(): { provinces: number; districts: number; total: number } {
  let districts = 0
  for (const p of CHINA_ADMIN_PROVINCES) {
    districts += p.children.length
  }
  return {
    provinces: CHINA_ADMIN_PROVINCES.length,
    districts,
    total: CHINA_ADMIN_PROVINCES.length + districts,
  }
}

export function findChinaRegionByCode(adcode: string | number): {
  code: number
  name: string
  pos?: readonly [number, number]
  province?: ChinaAdminProvince
} | null {
  const numeric = typeof adcode === "number" ? adcode : Number(String(adcode).trim())
  if (!Number.isFinite(numeric)) return null
  for (const p of CHINA_ADMIN_PROVINCES) {
    if (p.code === numeric) return { code: p.code, name: p.name, pos: p.pos, province: p }
    const child = p.children.find((c) => c.code === numeric)
    if (child) return { code: child.code, name: child.name, pos: child.pos ?? p.pos, province: p }
  }
  return null
}

export function filterChinaAdminRegions(params: {
  query?: string
  initial?: string
}): ChinaAdminProvince[] {
  const q = (params.query ?? "").trim().toLowerCase()
  const init = (params.initial ?? "").trim().toUpperCase()
  return CHINA_ADMIN_PROVINCES.flatMap<ChinaAdminProvince>((prov) => {
    if (init && prov.initial !== init) return []
    if (!q) return [prov]
    const provMatch = prov.name.toLowerCase().includes(q) || String(prov.code).includes(q)
    const matchedChildren = prov.children.filter(
      (c) => c.name.toLowerCase().includes(q) || String(c.code).includes(q),
    )
    if (provMatch) return [prov]
    if (matchedChildren.length > 0) return [{ ...prov, children: matchedChildren }]
    return []
  })
}
