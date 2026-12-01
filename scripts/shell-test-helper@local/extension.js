// Nur für scripts/shell-test.sh in einer headless Prüf-Shell: erlaubt org.gnome.Shell.Eval und Screenshots.
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class ShellTestHelper extends Extension {
    enable() {
        global.context.unsafe_mode = true;
    }

    disable() {
        global.context.unsafe_mode = false;
    }
}
