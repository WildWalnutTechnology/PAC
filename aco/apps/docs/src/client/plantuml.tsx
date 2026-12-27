import { ui } from "./i18n.js";
import "./boardTools.css";

export const PLANTUML_SAMPLE = `@startuml
actor "${ui("用户")}" as User
participant "${ui("文档")}" as Doc
database "${ui("存储")}" as Store
User -> Doc: ${ui("编辑内容")}
Doc -> Store: ${ui("保存")}
Store --> Doc: ${ui("成功")}
Doc --> User: ${ui("已保存")}
@enduml`;
