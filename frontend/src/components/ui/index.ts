// ============================================
// Neryth 4.0 UI Components
// Ultra-premium component library
// ============================================

// Core UI Components
export { Button, type ButtonProps } from './button';
export {
    Card,
    CardHeader,
    CardContent,
    CardFooter,
    StatCard,
    type CardProps,
    type StatCardProps,
} from './card';
export {
    Input,
    Label,
    Textarea,
    Select,
    type InputProps,
    type LabelProps,
    type TextareaProps,
    type SelectProps,
} from './input';
export { Badge, type BadgeProps } from './badge';
export {
    SpotlightCard,
    SpotlightContainer,
    type SpotlightCardProps,
    type SpotlightContainerProps,
} from './spotlight';

// NEW: Tooltip & Popover
export { Tooltip, TooltipProvider, type TooltipProps } from './tooltip';
export {
    Popover,
    PopoverContent,
    PopoverTrigger,
    type PopoverProps,
    type PopoverContentProps,
} from './popover';

// NEW: Dropdown Menu
export {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuCheckboxItem,
    DropdownMenuSeparator,
    DropdownMenuLabel,
    DropdownMenuGroup,
    DropdownMenuSub,
    DropdownMenuSubTrigger,
    DropdownMenuSubContent,
} from './dropdown-menu';

// NEW: Tabs
export {
    Tabs,
    TabsList,
    TabsTrigger,
    TabsContent,
    type TabsProps,
    type TabsListProps,
    type TabsTriggerProps,
    type TabsContentProps,
} from './tabs';

// NEW: Dialog/Modal
export {
    Dialog,
    DialogTrigger,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
    type DialogProps,
    type DialogContentProps,
} from './dialog';

// NEW: Toast System
export {
    ToastProvider,
    useToast,
    toast,
    type Toast,
    type ToastProviderProps,
} from './toast';

// NEW: Avatar
export {
    Avatar,
    AvatarGroup,
    type AvatarProps,
    type AvatarGroupProps,
} from './avatar';

// NEW: Progress & Stepper
export {
    Progress,
    CircularProgress,
    Stepper,
    type ProgressProps,
    type CircularProgressProps,
    type StepperProps,
} from './progress';

// NEW: Switch
export { Switch, type SwitchProps } from './switch';

// Form Components
// NEW: DatePicker
export {
    DatePicker,
    DatePickerCalendar,
    DateInput,
    type DatePickerProps,
} from './datepicker';

// NEW: Slider
export { Slider, type SliderProps } from './slider';

// NEW: Combobox & TagInput
export {
    Combobox,
    TagInput,
    type ComboboxProps,
    type ComboboxOption,
    type TagInputProps,
} from './combobox';

// NEW: File Upload
export {
    FileUpload,
    ImageUpload,
    type FileUploadProps,
    type ImageUploadProps,
} from './file-upload';

// Mobile UX Components
// NEW: Swipeable
export {
    Swipeable,
    SwipeableListItem,
    PullToRefresh,
    type SwipeableProps,
    type SwipeableListItemProps,
    type PullToRefreshProps,
} from './swipeable';

// NEW: Bottom Sheet
export {
    BottomSheet,
    BottomSheetTrigger,
    ActionSheet,
    ConfirmSheet,
    type BottomSheetProps,
    type ActionSheetProps,
    type ConfirmSheetProps,
    type Action,
} from './bottom-sheet';

// Legacy component exports (backward compatibility)
export { default as GlassCard } from './GlassCard';
export { default as AnimatedButton } from './AnimatedButton';
export { AnimatedButton as AnimatedButtonNamed } from './AnimatedButton';
export { default as FormInput } from './FormInput';
export { FormInput as FormInputNamed } from './FormInput';
export { default as CustomTable } from './CustomTable';
