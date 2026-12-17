# Oysterun Host Terminal login init for Bash 4.4+.
# Invoked via `ENV=<this-file> bash --posix -l` so Bash preserves genuine
# login-shell semantics (`shopt -q login_shell`, `logout`, `~/.bash_logout`)
# without ever altering `$HOME`. Restores normal non-POSIX Bash mode and
# original `ENV` before sourcing `/etc/profile` and user login profiles so
# system and user hooks both see the real `$HOME`.
# Guards wrapped colored prompts against GNU Readline 8.2/8.3 cursor-position
# miscalculation while expanding PS1 at most once and keeping unaffected
# wide-desktop, short, plain, and Unicode prompts untouched.

if [ -n "${__OYSTERUN_HAS_ORIG_ENV:-}" ]; then
  export ENV="${__OYSTERUN_ORIG_ENV-}"
else
  unset ENV
fi
unset __OYSTERUN_HAS_ORIG_ENV __OYSTERUN_ORIG_ENV

unset POSIXLY_CORRECT
set +o posix
shopt -u inherit_errexit 2>/dev/null || true

if [ -r /etc/profile ]; then
  . /etc/profile
fi

if [ -n "${HOME:-}" ]; then
  if [ -r "$HOME/.bash_profile" ]; then
    . "$HOME/.bash_profile"
  elif [ -r "$HOME/.bash_login" ]; then
    . "$HOME/.bash_login"
  elif [ -r "$HOME/.profile" ]; then
    . "$HOME/.profile"
  fi
fi

# Bash 4.4+ provides ${var@P} prompt expansion and includes the Readline builds
# affected by multi-line invisible-sequence wrap miscalculation (e.g. 5.2.21).
if [ "${BASH_VERSINFO[0]:-0}" -gt 4 ] || { [ "${BASH_VERSINFO[0]:-0}" -eq 4 ] && [ "${BASH_VERSINFO[1]:-0}" -ge 4 ]; }; then
  __oysterun_set_rc() {
    return "$1"
  }

  __oysterun_utf8_byte_len() {
    local LC_ALL=C
    __oysterun_vlen=${#1}
  }

  # Compute terminal cell display width without external forks:
  # - Pure ASCII (bytes == chars): O(1) exact width.
  # - Multi-byte UTF-8: extract each Unicode scalar value via printf '%d' "'$ch"
  #   and classify zero-width combining/format marks (0), East Asian Wide /
  #   Fullwidth / Emoji (2), and standard single-cell characters (1, including
  #   ASCII, accented Latin, em dashes, box drawing, and Powerline glyphs).
  __oysterun_display_width() {
    local __s="$1"
    local __chars=${#__s}
    local __bytes=0
    __oysterun_utf8_byte_len "$__s"
    __bytes=$__oysterun_vlen
    if [ "$__bytes" -eq "$__chars" ]; then
      __oysterun_vlen=$__chars
      return 0
    fi
    local __w=0 __i=0 __ch="" __cp=0
    while [ "$__i" -lt "$__chars" ]; do
      __ch="${__s:__i:1}"
      __cp=0
      printf -v __cp '%d' "'$__ch" 2>/dev/null || __cp=63
      if (( __cp < 0x300 )); then
        if (( __cp >= 0x20 && __cp != 0x7F )); then
          __w=$((__w + 1))
        fi
      elif (( (__cp >= 0x0300 && __cp <= 0x036F) \
        || (__cp >= 0x0483 && __cp <= 0x0489) \
        || (__cp >= 0x0591 && __cp <= 0x05BD) \
        || __cp == 0x05BF || __cp == 0x05C1 || __cp == 0x05C2 || __cp == 0x05C4 || __cp == 0x05C5 || __cp == 0x05C7 \
        || (__cp >= 0x0610 && __cp <= 0x061A) \
        || (__cp >= 0x064B && __cp <= 0x065F) \
        || __cp == 0x0670 \
        || (__cp >= 0x06D6 && __cp <= 0x06DC) \
        || (__cp >= 0x06DF && __cp <= 0x06E4) \
        || __cp == 0x06E7 || __cp == 0x06E8 \
        || (__cp >= 0x06EA && __cp <= 0x06ED) \
        || __cp == 0x0E31 || (__cp >= 0x0E34 && __cp <= 0x0E3A) || (__cp >= 0x0E47 && __cp <= 0x0E4E) \
        || (__cp >= 0x1160 && __cp <= 0x11FF) \
        || (__cp >= 0x1AB0 && __cp <= 0x1AFF) \
        || (__cp >= 0x1DC0 && __cp <= 0x1DFF) \
        || (__cp >= 0x200B && __cp <= 0x200F) \
        || (__cp >= 0x2028 && __cp <= 0x202E) \
        || (__cp >= 0x2060 && __cp <= 0x206F) \
        || (__cp >= 0x20D0 && __cp <= 0x20FF) \
        || (__cp >= 0x302A && __cp <= 0x302D) \
        || __cp == 0x3099 || __cp == 0x309A \
        || (__cp >= 0xFE00 && __cp <= 0xFE0F) \
        || (__cp >= 0xFE20 && __cp <= 0xFE2F) \
        || __cp == 0xFEFF \
        || (__cp >= 0xE0100 && __cp <= 0xE01EF) )); then
        :
      elif (( (__cp >= 0x1100 && __cp <= 0x115F) \
        || __cp == 0x231A || __cp == 0x231B || __cp == 0x2329 || __cp == 0x232A \
        || (__cp >= 0x23E9 && __cp <= 0x23EC) || __cp == 0x23F0 || __cp == 0x23F3 \
        || __cp == 0x25FD || __cp == 0x25FE || __cp == 0x2614 || __cp == 0x2615 \
        || (__cp >= 0x2648 && __cp <= 0x2653) \
        || __cp == 0x267F || __cp == 0x2693 || __cp == 0x26A1 || __cp == 0x26AA || __cp == 0x26AB \
        || __cp == 0x26BD || __cp == 0x26BE || __cp == 0x26C4 || __cp == 0x26C5 || __cp == 0x26CE \
        || __cp == 0x26D4 || __cp == 0x26EA || __cp == 0x26F2 || __cp == 0x26F3 || __cp == 0x26F5 \
        || __cp == 0x26FA || __cp == 0x26FD || __cp == 0x2705 || __cp == 0x270A || __cp == 0x270B \
        || __cp == 0x2728 || __cp == 0x274C || __cp == 0x274E || (__cp >= 0x2753 && __cp <= 0x2755) \
        || __cp == 0x2757 || (__cp >= 0x2795 && __cp <= 0x2797) || __cp == 0x27B0 || __cp == 0x27BF \
        || __cp == 0x2B1B || __cp == 0x2B1C || __cp == 0x2B50 || __cp == 0x2B55 \
        || (__cp >= 0x2E80 && __cp <= 0x303E) \
        || (__cp >= 0x3041 && __cp <= 0x33FF) \
        || (__cp >= 0x3400 && __cp <= 0x4DBF) \
        || (__cp >= 0x4E00 && __cp <= 0xA4CF) \
        || (__cp >= 0xA960 && __cp <= 0xA97C) \
        || (__cp >= 0xAC00 && __cp <= 0xD7A3) \
        || (__cp >= 0xF900 && __cp <= 0xFAFF) \
        || (__cp >= 0xFE10 && __cp <= 0xFE19) \
        || (__cp >= 0xFE30 && __cp <= 0xFE6F) \
        || (__cp >= 0xFF00 && __cp <= 0xFF60) \
        || (__cp >= 0xFFE0 && __cp <= 0xFFE6) \
        || (__cp >= 0x16FE0 && __cp <= 0x16FE4) || __cp == 0x16FF0 || __cp == 0x16FF1 \
        || (__cp >= 0x17000 && __cp <= 0x187F7) \
        || (__cp >= 0x18800 && __cp <= 0x18CD5) \
        || (__cp >= 0x18D00 && __cp <= 0x18D08) \
        || (__cp >= 0x1AFF0 && __cp <= 0x1B2FB) \
        || __cp == 0x1F004 || __cp == 0x1F0CF || __cp == 0x1F18E \
        || (__cp >= 0x1F191 && __cp <= 0x1F19A) \
        || (__cp >= 0x1F200 && __cp <= 0x1F2FF) \
        || (__cp >= 0x1F300 && __cp <= 0x1F64F) \
        || (__cp >= 0x1F680 && __cp <= 0x1F6FF) \
        || (__cp >= 0x1F900 && __cp <= 0x1FAFF) \
        || (__cp >= 0x20000 && __cp <= 0x2FFFD) \
        || (__cp >= 0x30000 && __cp <= 0x3FFFD) )); then
        __w=$((__w + 2))
      else
        __w=$((__w + 1))
      fi
      __i=$((__i + 1))
    done
    __oysterun_vlen=$__w
  }

  __oysterun_split_expanded_prompt() {
    local __exp="$1"
    local __re_sym='^(.*)([#$%>][[:space:]]*('$'\001''[^'$'\002'']*'$'\002''[[:space:]]*)*)$'
    if [[ "$__exp" =~ $__re_sym ]] && [ -n "${BASH_REMATCH[1]:-}" ]; then
      __oysterun_split_out="${BASH_REMATCH[1]}"$'\n'"${BASH_REMATCH[2]}"
    elif [[ "$__exp" == *$'\002'* ]]; then
      local __after="${__exp##*$'\002'}"
      local __before="${__exp%$'\002'*}"$'\002'
      if [ -n "$__after" ] && [ "${#__after}" -le 16 ]; then
        __oysterun_split_out="${__before}"$'\n'"${__after# }"
      else
        __oysterun_split_out="${__exp}"$'\n'
      fi
    else
      __oysterun_split_out="${__exp}"$'\n'
    fi
  }

  __oysterun_split_raw_prompt() {
    local __cur="$1"
    local __re_sym='^(.*[^\\]|)((\\\$|[#$%>])[[:space:]]*((\\\[[^]]*\\\]|'$'\001''[^'$'\002'']*'$'\002'')[[:space:]]*)*)$'
    if [[ "$__cur" =~ $__re_sym ]] && [ -n "${BASH_REMATCH[1]:-}" ]; then
      __oysterun_split_out="${BASH_REMATCH[1]}"$'\n'"${BASH_REMATCH[2]}"
    elif [[ "$__cur" == *'\]'* ]]; then
      local __after="${__cur##*\\]}"
      local __before="${__cur%\\]*}"'\]'
      if [ -n "$__after" ] && [ "${#__after}" -le 16 ]; then
        __oysterun_split_out="${__before}"$'\n'"${__after# }"
      else
        __oysterun_split_out="${__cur}"$'\n'
      fi
    elif [[ "$__cur" == *$'\002'* ]]; then
      local __after="${__cur##*$'\002'}"
      local __before="${__cur%$'\002'*}"$'\002'
      if [ -n "$__after" ] && [ "${#__after}" -le 16 ]; then
        __oysterun_split_out="${__before}"$'\n'"${__after# }"
      else
        __oysterun_split_out="${__cur}"$'\n'
      fi
    else
      __oysterun_split_out="${__cur}"$'\n'
    fi
  }

  __oysterun_guard_wrapped_ps1() {
    local __oysterun_rc=$?
    local __oysterun_cur="${PS1-}"

    # Track whether PS1 is still the managed prompt we set, wrapped around it
    # (e.g. virtualenv activate prepending "(venv) "), or replaced by the user.
    if [ -n "${__oysterun_ps1_managed-}" ] && [ "$__oysterun_cur" = "$__oysterun_ps1_managed" ]; then
      __oysterun_cur="${__oysterun_ps1_raw-}"
    elif [ -n "${__oysterun_ps1_managed-}" ] && [[ "$__oysterun_cur" == *"$__oysterun_ps1_managed"* ]]; then
      __oysterun_cur="${__oysterun_cur//"$__oysterun_ps1_managed"/${__oysterun_ps1_raw-}}"
      __oysterun_ps1_raw="$__oysterun_cur"
    else
      __oysterun_ps1_raw="$__oysterun_cur"
      __oysterun_ps1_managed=""
    fi

    # Fast exit when the final line of PS1 has no nonprinting markers (\[ or \001).
    local __oysterun_raw_tail="$__oysterun_cur"
    __oysterun_raw_tail="${__oysterun_raw_tail##*$'\n'}"
    __oysterun_raw_tail="${__oysterun_raw_tail##*\\n}"
    if [[ "$__oysterun_raw_tail" != *'\['* && "$__oysterun_raw_tail" != *$'\001'* ]]; then
      if [ -n "${__oysterun_ps1_managed-}" ]; then
        PS1="$__oysterun_ps1_raw"
        __oysterun_ps1_managed=""
      fi
      return "$__oysterun_rc"
    fi

    # Query the live kernel PTY width (falling back to $COLUMNS) without
    # clamping wide desktops so unaffected desktop prompts stay single-line.
    local __oysterun_cols=""
    local __oysterun_stty=""
    __oysterun_stty="$(stty size 2>/dev/null || true)"
    __oysterun_cols="${__oysterun_stty#* }"
    if ! [[ "$__oysterun_cols" =~ ^[0-9]+$ ]] || [ "$__oysterun_cols" -le 0 ]; then
      __oysterun_cols="${COLUMNS:-0}"
    fi
    if ! [[ "$__oysterun_cols" =~ ^[0-9]+$ ]] || [ "$__oysterun_cols" -le 0 ]; then
      return "$__oysterun_rc"
    fi

    # Expand PS1 at most once. When promptvars is enabled and PS1 contains a
    # variable or command substitution, render through ${__oysterun_ps1_rendered}
    # so Bash displays the already-expanded string without running $(...) twice.
    local __oysterun_promptvars=0
    if shopt -q promptvars 2>/dev/null; then
      __oysterun_promptvars=1
    fi
    local __oysterun_has_dynamic=0
    local __oysterun_re_dyn='(^|[^\\])(\$(\(|\{|[A-Za-z_@*#?$!-])|`)'
    if [ "$__oysterun_promptvars" -eq 1 ] && [[ "$__oysterun_cur" =~ $__oysterun_re_dyn ]]; then
      __oysterun_has_dynamic=1
    fi

    local __oysterun_exp=""
    local __oysterun_exp_tail=""
    if [ "$__oysterun_has_dynamic" -eq 1 ]; then
      __oysterun_set_rc "$__oysterun_rc"
      __oysterun_exp="${__oysterun_cur@P}"
      __oysterun_exp_tail="${__oysterun_exp##*$'\n'}"
    else
      __oysterun_set_rc "$__oysterun_rc"
      __oysterun_exp_tail="${__oysterun_raw_tail@P}"
      __oysterun_exp_tail="${__oysterun_exp_tail##*$'\n'}"
    fi

    # Strip RL_PROMPT_START_IGNORE (\001) .. RL_PROMPT_END_IGNORE (\002) spans
    # from the trailing line, measuring both total display width and the display
    # column of each invisible sequence.
    local __oysterun_rest="$__oysterun_exp_tail"
    local __oysterun_invis_blocks=0
    local -a __oysterun_invis_pos=()
    local __oysterun_seg=""
    local __oysterun_vlen=0
    local __oysterun_total_w=0
    while [[ "$__oysterun_rest" == *$'\001'* ]]; do
      __oysterun_seg="${__oysterun_rest%%$'\001'*}"
      if [ -n "$__oysterun_seg" ]; then
        __oysterun_display_width "$__oysterun_seg"
        __oysterun_total_w=$((__oysterun_total_w + __oysterun_vlen))
      fi
      __oysterun_invis_pos+=("$__oysterun_total_w")
      __oysterun_rest="${__oysterun_rest#*$'\001'}"
      if [[ "$__oysterun_rest" == *$'\002'* ]]; then
        __oysterun_rest="${__oysterun_rest#*$'\002'}"
        __oysterun_invis_blocks=$((__oysterun_invis_blocks + 1))
      else
        __oysterun_rest=""
      fi
    done
    if [ -n "$__oysterun_rest" ]; then
      __oysterun_display_width "$__oysterun_rest"
      __oysterun_total_w=$((__oysterun_total_w + __oysterun_vlen))
    fi

    local __oysterun_needs_wrap=0
    if [ "$__oysterun_invis_blocks" -gt 0 ] && [ "$__oysterun_total_w" -ge "$__oysterun_cols" ]; then
      __oysterun_needs_wrap=1
    elif [ "$__oysterun_invis_blocks" -gt 1 ] && [ "$__oysterun_total_w" -ge 80 ]; then
      # Shared-terminal resize guard (e.g. Desktop 132 -> Phone 47 cols without
      # Enter): Readline 8.2's WRAP_OFFSET miscomputes the first keystroke when
      # a colored prompt spans >= 3 lines at phone width (L >= 2*W, W in 40..56)
      # with an invisible sequence on a middle line (W <= pos < (L/W)*W).
      # Ordinary single-line desktop prompts (< 80 cols) remain untouched.
      local __oysterun_max_w=$((__oysterun_total_w / 2))
      if [ "$__oysterun_max_w" -gt 56 ]; then
        __oysterun_max_w=56
      fi
      local __oysterun_p=0 __oysterun_w=0 __oysterun_hi=0
      for __oysterun_p in "${__oysterun_invis_pos[@]}"; do
        if [ "$__oysterun_p" -ge 40 ] && [ "$__oysterun_p" -lt "$__oysterun_total_w" ]; then
          __oysterun_hi=$__oysterun_max_w
          if [ "$__oysterun_p" -lt "$__oysterun_hi" ]; then
            __oysterun_hi=$__oysterun_p
          fi
          __oysterun_w=40
          while [ "$__oysterun_w" -le "$__oysterun_hi" ]; do
            if [ "$__oysterun_p" -lt "$(( (__oysterun_total_w / __oysterun_w) * __oysterun_w ))" ]; then
              __oysterun_needs_wrap=1
              break 2
            fi
            __oysterun_w=$((__oysterun_w + 1))
          done
        fi
      done
    fi

    if [ "$__oysterun_has_dynamic" -eq 1 ]; then
      if [ "$__oysterun_needs_wrap" -eq 1 ]; then
        local __oysterun_split_out=""
        __oysterun_split_expanded_prompt "$__oysterun_exp"
        __oysterun_ps1_rendered="$__oysterun_split_out"
      else
        __oysterun_ps1_rendered="$__oysterun_exp"
      fi
      PS1='${__oysterun_ps1_rendered}'
      __oysterun_ps1_managed='${__oysterun_ps1_rendered}'
    elif [ "$__oysterun_needs_wrap" -eq 1 ]; then
      local __oysterun_split_out=""
      __oysterun_split_raw_prompt "$__oysterun_cur"
      PS1="$__oysterun_split_out"
      __oysterun_ps1_managed="$__oysterun_split_out"
    elif [ -n "${__oysterun_ps1_managed-}" ]; then
      PS1="$__oysterun_ps1_raw"
      __oysterun_ps1_managed=""
    fi
    return "$__oysterun_rc"
  }

  # Preserve any user PROMPT_COMMAND (array or string), running our guard last
  # so user commands see the real $? and any dynamic PS1 they set is protected.
  if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null || true)" == "declare -a "* ]]; then
    PROMPT_COMMAND+=(__oysterun_guard_wrapped_ps1)
  elif [ -n "${PROMPT_COMMAND:-}" ]; then
    PROMPT_COMMAND="${PROMPT_COMMAND%;}"$'\n''__oysterun_guard_wrapped_ps1'
  else
    PROMPT_COMMAND='__oysterun_guard_wrapped_ps1'
  fi
fi
